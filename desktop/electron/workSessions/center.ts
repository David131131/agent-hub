import { randomUUID } from 'node:crypto';
import { newRunId } from '../../../src/core/executor.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { deliveryRecord } from '../../../src/core/review.js';
import { usageTotals } from '../../../src/core/usage.js';
import { checkBudget, dailyBudget, usageReport } from '../../../src/core/usageStore.js';
import type { WorkCommand, WorkRound, WorkState, WorkSession } from '../../src/shared/workSessions.js';
import type { ProjectSessions } from '../sessions.js';
import { redact } from '../runtime/process.js';
import { active, WorkBook, workCommand, type StoredWork } from './store.js';
import { perform, targets, type WorkTarget } from './worker.js';

type Confirm = (dir: string, detail: string, signal: AbortSignal) => Promise<boolean>;
type Live = { key: string; id: string; dir: string; controller: AbortController; session: WorkSession };
const stale = () => Error('工作会话、项目或候选已改变，请刷新后重试。');

// Cache only the presentation of completed reviews during progress/draft bursts.
// Starting work always re-reads the authoritative delivery.
const displayed = new WeakMap<WorkRound, { at: number; value: WorkRound; blocked?: string }>();
function reconcile(book: WorkBook, row: StoredWork, fresh = false) {
  const s = row.session;
  let blocked: string | undefined;
  const rounds = s.rounds.map((round) => {
    if (!round.head) return round;
    const known = displayed.get(round);
    const current = round.id === s.candidateId;
    if (!fresh && known && Date.now() - known.at < 1500) {
      if (current) blocked = known.blocked;
      return known.value;
    }
    try {
      const { cwd, d, identity } = deliveryRecord(round.id);
      if (cwd !== book.dir || identity !== book.projectKey || d.comparison?.head !== round.head) throw stale();
      const reason = d.outcome !== 'pending' ? '候选已处理，请基于当前项目新建工作会话。' : undefined;
      if (current) blocked = reason;
      let value: WorkRound = { ...round, canReview: true };
      if (d.published) value = { ...value, phase: 'published', message: '已采纳到项目' };
      else if (d.outcome === 'reverted' || d.outcome === 'discarded')
        value = {
          ...round,
          phase: d.outcome,
          message: d.outcome === 'reverted' ? '已撤销本次采纳' : '已放弃候选',
          canReview: false,
        };
      else if (d.outcome !== 'pending') throw stale();
      if (round.ended) displayed.set(round, { at: Date.now(), value, blocked: reason });
      return value;
    } catch {
      if (round.id === s.candidateId) blocked = '候选记录不可用，请检查运行历史。';
      return { ...round, canReview: false, message: '无法核对原记录' };
    }
  });
  return { ...s, rounds, blocked };
}
export class WorkCenter {
  private books = new Map<string, WorkBook>();
  private jobs = new Map<string, Live>();
  onChange?: (dir: string, completed?: WorkSession) => void;
  constructor(
    private readonly projects: ProjectSessions,
    private readonly confirm: Confirm,
  ) {}
  progress() {
    return Object.fromEntries(
      [...this.jobs.entries()].map(([requestId, { dir, id, session }]) => [
        dir,
        {
          id,
          requestId,
          title: session.title,
          member: session.member.id,
          message: session.rounds.at(-1)?.message ?? '',
        },
      ]),
    );
  }
  notify(dir: string, completed?: WorkSession) {
    try {
      this.onChange?.(dir, completed);
    } catch {
      /* the next read uses the persisted state */
    }
  }
  forget(dir: string) {
    for (const [key, book] of this.books)
      if (book.dir === dir && !this.projects.hasWorkSession(dir)) this.books.delete(key);
  }
  command(dir: string, input: WorkCommand): WorkState {
    const action = workCommand.parse(input);
    if (action.type === 'stop') {
      const job = this.jobs.get(action.requestId);
      if (job && job.dir === dir && job.id === action.id && job.key === action.projectKey) job.controller.abort();
    }
    const key = projectKey(this.projects.previewRoot(dir));
    if (action.type !== 'list' && action.projectKey !== key) throw stale();
    const w = this.projects.states.find((s) => s.path === dir);
    if (!w) throw stale();
    let book = this.books.get(key);
    if (!book || book.dir !== dir) {
      if (book && [...this.jobs.values()].some((j) => j.key === key)) throw stale();
      book = new WorkBook(dir, key);
      this.books.set(key, book);
    }
    let members: WorkTarget[] = [];
    let remaining: number | undefined;
    let warning = book.warning;
    try {
      remaining = dailyBudget(dir).remaining;
      members = targets(this.projects, dir, w.conversationId);
    } catch (error) {
      if (action.type === 'create' || action.type === 'run') throw error;
      warning = '暂时无法核对当前成员和预算，仍可查看记录并保存草稿。';
    }
    const state = (): WorkState => ({
      projectKey: key,
      revision: book.revision,
      warning,
      remaining,
      busy:
        w.activity !== 'idle'
          ? '主任务进行中，可先保存下一轮草稿。'
          : this.projects.hasWorkSession(dir)
            ? '本项目已有成员在工作。'
            : undefined,
      members: members.map((t) => t.member),
      sessions: Array.from(book.entries.values(), (row) =>
        reconcile(book, row, action.type === 'list' && !this.projects.hasWorkSession(dir)),
      ).sort((a, b) => b.updated - a.updated),
    });
    if (action.type === 'list') return state();
    if (action.type === 'create') {
      const found = members.find((t) => t.member.id === action.member && t.member.fingerprint === action.fingerprint);
      if (!found || found.member.blocked) throw stale();
      const session: WorkSession = {
        id: randomUUID(),
        title: '新工作会话',
        member: found.member,
        draft: '',
        updated: Date.now(),
        rounds: [],
      };
      book.save({ projectKey: key, session });
      const result = state();
      result.sessions = [session, ...result.sessions.filter((s) => s.id !== session.id)];
      return result;
    }
    const row = book.entries.get(action.id);
    if (!row) throw stale();
    const s = row.session;
    const last = s.rounds.at(-1);
    if (action.type === 'run') {
      if (
        action.lastId !== last?.id ||
        action.candidateId !== s.candidateId ||
        (last && active(last)) ||
        reconcile(book, row, true).blocked
      )
        throw stale();
      const target = members.find((t) => t.member.id === s.member.id && t.member.fingerprint === action.fingerprint);
      if (!target || target.member.blocked || target.member.fingerprint !== s.member.fingerprint)
        throw Error('成员、模型或权限改变，请重新选择工作成员。');
      if (s.rounds.length >= 100 || Buffer.byteLength(JSON.stringify(row, null, 2)) > 6 * 1024 * 1024)
        throw Error('工作会话已满，请另建会话。');
      checkBudget(dir);
      const controller = new AbortController();
      const round: WorkRound = {
        id: newRunId(),
        taskId: 'work',
        prompt: action.text.trim(),
        phase: 'confirming',
        message: '正在核对来源，等待确认',
        started: Date.now(),
        activity: [],
        files: [],
        checks: [],
      };
      if (this.jobs.has(round.id)) throw stale();
      const claim = this.projects.claimWork(dir, controller);
      const before = { ...s };
      try {
        if (!last && s.title === '新工作会话') s.title = round.prompt.replace(/\s+/g, ' ').slice(0, 45);
        s.updated = round.started;
        s.draft = '';
        s.rounds = [...s.rounds, round];
        book.save(row);
      } catch (error) {
        Object.assign(s, before);
        claim.release();
        throw error;
      }
      this.jobs.set(round.id, { key, dir, id: s.id, controller, session: s });
      this.notify(dir);
      void this.run(book, row, round, target, controller.signal, claim);
    } else {
      const before = { title: s.title, draft: s.draft, updated: s.updated };
      if (action.type === 'rename') {
        s.title = action.title;
        s.updated = Date.now();
      }
      if (action.type === 'draft') s.draft = action.text;
      if (action.type === 'stop' && last?.id === action.requestId && active(last)) {
        last.phase = 'stopping';
        last.message = '正在停止本轮，保留此前候选';
      }
      try {
        book.save(row);
      } catch (e) {
        Object.assign(s, before);
        throw e;
      }
    }
    return state();
  }
  private async run(
    book: WorkBook,
    item: StoredWork,
    round: WorkRound,
    target: WorkTarget,
    signal: AbortSignal,
    claim: { conversationId: string; release: () => void },
  ) {
    const { dir } = book;
    const s = item.session;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const notify = () => {
      book.revision++;
      timer ??= setTimeout(() => {
        timer = undefined;
        this.notify(dir);
      }, 80);
    };
    try {
      await perform({
        sessions: this.projects,
        dir,
        cid: claim.conversationId,
        item,
        round,
        target,
        signal,
        save: () => book.save(item),
        notify,
        confirm: (detail) => this.confirm(dir, detail, signal),
      });
    } catch (error) {
      const reason = error instanceof Error ? redact(error.message).slice(0, 500) : '工作未完成。';
      const stopped = signal.aborted || reason.startsWith('已取消') || reason.startsWith('你已拒绝');
      round.phase = stopped ? 'stopped' : 'failed';
      round.message = signal.aborted ? '已停止本轮。此前的候选未被覆盖。' : reason;
      if (!s.draft && !round.activity.length) s.draft = round.prompt;
    } finally {
      try {
        const usage = await usageReport(dir);
        const totals = usageTotals(usage.records.filter((r) => r.runId === round.id));
        if (!usage.incomplete) {
          round.calls = totals.calls;
          round.tokens = totals.reported === totals.calls ? totals.tokens : undefined;
        }
      } catch {
        /* a missing meter cannot invalidate a candidate */
      }
      clearTimeout(timer);
      s.updated = round.ended = Date.now();
      try {
        book.save(item);
      } catch {
        book.revision++;
        book.warning = '本轮状态仅保留在内存，请检查本机存储及运行历史。';
      }
      this.jobs.delete(round.id);
      claim.release();
      this.notify(dir, s);
    }
  }
}
