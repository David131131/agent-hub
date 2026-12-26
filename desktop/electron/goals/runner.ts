import { randomUUID } from 'node:crypto';
import { inspectStageTests, stageWarningText } from '../workSessions/validation99/index.js';
import { language, tr } from '../../src/i18n/index.js';
import type { GoalAction, GoalProgress, GoalEventKind } from '../../src/shared/goals.js';
import type { CoordinationRecord, TaskGrant } from '../../src/shared/coordination.js';
import type { WorkRound, WorkState } from '../../src/shared/workSessions.js';
import type { WorkBook } from '../workSessions/store.js';
import type { Binding } from '../workSessions/coordination.js';
import type { Ledger } from '../workSessions/coordinationStore.js';
import { assessRound, nextPrompt } from '../workSessions/autonomy/index.js';

type Seed = NonNullable<Binding['autonomy']>;
interface Context {
  ledger: Ledger;
  book: WorkBook;
  state(): WorkState;
  snapshot(): Promise<CoordinationRecord>;
  persist(): void;
  dispatch(task: TaskGrant, i: number, seed?: Seed): Promise<void>;
  stopped(i: number): boolean;
  check(): void;
}
const stale = () => Error(tr('阶段或候选已改变，请重新核对。'));
const blocked = () => Error(tr('需要人工检查，未再次派发。'));

export function newProgress(): GoalProgress {
  return {
    current: 0,
    state: 'running',
    revision: 1,
    done: [],
    repairs: 0,
    handoffs: 0,
    adjustments: 0,
    reason: tr('核对持续开发授权'),
    events: [],
  };
}

// A single writer drives progress. Status, window focus, notifications and timers
// cannot start another iteration. Only an explicit answer can release a gate.
export class GoalRunner {
  private waiting?: () => void;
  private paused = false;
  private readonly signatures = new Set<string>();
  private get progress() {
    return this.ctx.ledger.progress!;
  }
  constructor(private ctx: Context) {}

  private event(kind: GoalEventKind, message: string, round?: WorkRound) {
    const p = this.progress;
    const { tasks, grant } = this.ctx.ledger;
    const i = p.current;
    p.revision++;
    p.reason = message.slice(0, 950);
    p.events = [
      ...p.events.slice(-79),
      {
        kind,
        message: p.reason,
        at: Date.now(),
        taskId: tasks[i].taskId,
        member: grant.tasks[i].member,
        sessionId: tasks[i].sessionId,
        roundId: round?.id,
        head: round?.head,
      },
    ];
    this.ctx.ledger.message = p.reason;
  }
  control(action: GoalAction) {
    const p = this.progress;
    if (this.ctx.ledger.ended || action.revision !== p.revision || this.ctx.stopped(p.current)) throw stale();
    this.ctx.check();
    if (action.action === 'pause' && p.state === 'running') {
      this.paused = true;
      p.state = 'pausing';
      this.event('pause', tr('暂停已请求，当前操作结束后不再自动派发。'));
    } else if (action.action === 'resume' && p.canResume && this.waiting) {
      p.canResume = false;
      p.state = 'running';
      this.paused = false;
      this.event('resume', tr('已确认继续，将重新核对版本与授权。'));
      delete p.decision;
      const wake = this.waiting;
      this.waiting = undefined;
      try {
        this.ctx.persist();
      } catch (e) {
        this.ctx.book.warning = tr('无法保存持续开发进度，已停止。');
        throw e;
      } finally {
        wake();
      }
      return;
    } else throw stale();
    this.ctx.persist();
  }
  async beforeDispatch() {
    if (!this.paused) return;
    // Concurrent live instructions must never replace a pending resume gate.
    if (this.waiting) throw blocked();
    await this.gate('stage', true, tr('后续工作已暂停。'));
  }
  cancel() {
    this.waiting?.();
    this.waiting = undefined;
  }
  finish(state: 'review' | 'stopped' | 'failed', reason: string) {
    this.cancel();
    const p = this.progress;
    p.state = state;
    p.canResume = false;
    p.canRecover = false;
    if (state === 'failed' && !p.decision) p.decision = 'blocked';
    this.event(state === 'review' ? 'review' : 'stop', reason);
  }
  private guard() {
    this.ctx.check();
    if (this.ctx.stopped(this.progress.current)) throw Error(tr('持续开发已停止。'));
    if (this.ctx.book.warning) throw blocked();
  }
  private async gate(decision: NonNullable<GoalProgress['decision']>, required: boolean, reason: string) {
    this.guard();
    if (!required && !this.paused) return;
    const p = this.progress;
    if (this.waiting) throw blocked();
    p.state = this.paused ? 'paused' : 'waiting';
    p.decision = decision;
    p.canResume = true;
    this.event('wait', reason);
    const ready = new Promise<void>((resolve) => {
      this.waiting = resolve;
    });
    this.ctx.persist();
    await ready;
    this.guard();
  }
  private async verified(i: number, expected?: string) {
    const result = await this.ctx.snapshot();
    this.guard();
    const task = result.tasks[i];
    const r = task?.round;
    const s = task?.sessionId && this.ctx.book.entries.get(task.sessionId)?.session;
    if (
      !s ||
      !r?.ended ||
      s.rounds.at(-1)?.id !== r.id ||
      (expected && expected !== r.id) ||
      r.guidance?.some((g) => g.status === 'unknown' || g.status === 'sending') ||
      (r.head && (task.evidence !== 'current' || r.phase !== 'pending' || s.candidateId !== r.id))
    )
      throw stale();
    return r;
  }
  private budget(i: number) {
    const { grant, calls } = this.ctx.ledger;
    const remaining = this.ctx.state().remaining;
    if (calls >= grant.callLimit || remaining === 0) {
      this.progress.decision = 'budget';
      throw Error(tr('可用调用次数已用完，已保留当前进度。'));
    }
    // Do not spend the slots promised to later stages on automatic fixes.
    if (grant.callLimit - calls < grant.tasks.length - i) {
      this.progress.decision = 'budget';
      throw Error(tr('剩余调用不足以完成后续阶段，请核对预算。'));
    }
  }
  private async nextAttempt(i: number, r: WorkRound, kind: 'repair' | 'handoff', signature: string) {
    const { ledger, book } = this.ctx;
    const { grant } = ledger;
    const p = this.progress,
      limits = grant.autonomy!;
    const owner = ledger.tasks[i].sessionId!;
    const task = grant.tasks[i];
    const original = ledger.originalTasks![i];
    const isRepair = kind === 'repair';
    if (
      p.adjustments >= limits.adjustments ||
      (isRepair ? p.repairs >= limits.repairs || !r.head : p.handoffs >= limits.handoffs || !limits.backups.length)
    )
      throw blocked();
    const key = i + ':' + kind + ':' + signature;
    if (this.signatures.has(key)) throw Error(tr('相同问题再次出现，已停止重复尝试。'));
    this.signatures.add(key);
    this.budget(i);
    const backup = isRepair
      ? undefined
      : grant.backupMembers?.find(
          (m) =>
            m.id !== task.member &&
            this.ctx
              .state()
              .members.some((now) => !now.blocked && now.id === m.id && now.fingerprint === m.fingerprint),
        );
    if (!isRepair && !backup) throw blocked();
    const prompt = nextPrompt(original, r, kind).trim();
    if (!prompt || prompt.length > 16000 || prompt.includes('\0')) throw blocked();
    const reason = backup ? tr('交给已授权的接手成员') + ' · ' + backup.label : tr('由原成员修复并重新检查');
    await this.gate(kind, isRepair ? limits.mode === 'confirm' : limits.mode !== 'auto', reason);
    await this.verified(i, r.id);
    this.guard();
    if (this.paused) await this.gate(kind, true, reason);
    const current = book.entries.get(owner)!;
    const previous = current.session.candidateId;
    const previousRound = current.session.rounds.find((x) => x.id === previous);
    // A no-change failure can itself be based on an upstream candidate.
    // Carry that candidate forward, never the failed checkout or its thread.
    const inherited = !previous && task.candidateId && ledger.tasks.find((t) => t.roundId === task.candidateId);
    const sourceId = previousRound?.id ?? (inherited ? task.candidateId : undefined);
    const head = previousRound?.head ?? (inherited ? task.candidateHead : undefined);
    const sourceOwner = previousRound ? owner : (inherited || undefined)?.sessionId;
    if ((previous || task.candidateId) && (!sourceOwner || !sourceId || !head)) throw stale();
    if (isRepair && (previous !== r.id || r.head !== head)) throw stale();
    const seed = sourceId && head && sourceOwner ? { owner: sourceOwner, runId: sourceId, head, kind } : undefined;
    const sessionId = backup ? randomUUID() : owner;
    if (backup) {
      const member = this.ctx
        .state()
        .members.find((m) => m.id === backup.id && m.fingerprint === backup.fingerprint && !m.blocked);
      if (!member) throw stale();
      book.save({
        projectKey: book.projectKey,
        session: {
          id: sessionId,
          member,
          title: task.title.slice(0, 80),
          draft: '',
          rounds: [],
          updated: Date.now(),
        },
      });
      p.handoffs++;
    } else p.repairs++;
    p.adjustments++;
    grant.tasks[i] = {
      ...task,
      sessionId,
      prompt,
      lastId: backup ? undefined : r.id,
      candidateId: sourceId,
      candidateHead: head,
      ...(backup
        ? { member: backup.id, label: backup.label, fingerprint: backup.fingerprint, liveInput: false }
        : {}),
    };
    ledger.tasks[i] = { taskId: task.taskId, sessionId, phase: 'queued', message: reason };
    this.event(kind, reason, backup ? undefined : r);
    this.ctx.persist();
    return seed;
  }
  async run(recovered = false) {
    const { ledger } = this.ctx;
    const { grant } = ledger;
    const p = this.progress;
    p.canResume = false;
    p.canRecover = false;
    p.state = 'running';
    delete p.decision;
    this.event(
      recovered ? 'recover' : 'start',
      recovered ? tr('已重新授权，从未派发阶段继续。') : tr('开始持续开发'),
    );
    this.ctx.persist();
    for (let i = p.current; i < grant.tasks.length; i++) {
      this.guard();
      p.current = i;
      let seed: Seed | undefined;
      if (i > 0) {
        const previous = await this.verified(i - 1);
        if (!previous.head || p.done.at(-1) !== grant.tasks[i - 1].taskId) throw stale();
        const unchecked =
          previous.verification !== 'passed' ||
          !previous.checks.length ||
          previous.checks.some((c) => c.state !== 'passed');
        const same = grant.strategy==='continue';
        if (!recovered) {
          const warnings=await inspectStageTests(this.ctx.book.dir,grant.base,previous.head);
          this.guard();
          const locations=warnings.filter(w=>w.file).slice(0,4).map(w=>w.file.slice(-72)+(w.line?':'+w.line:'')).join(', ');
          const warning=warnings.length ? (language()==='zh-CN' ? stageWarningText(warnings) :
            'Review test changes before continuing. Existing tests may have changed, a placeholder may remain, or verification was incomplete. Continuing does not authorize editing tests.') : '';
          await this.gate(
            unchecked ? 'unchecked' : 'stage',
            !!warning || grant.autonomy!.mode === 'confirm' || (unchecked && (same || grant.autonomy!.mode !== 'auto')),
            [warning, locations, unchecked ? tr('上一阶段未完整验证，是否沿用该候选继续？') : tr('阶段已完成，等待确认下一阶段。')].filter(Boolean).join(' '),
          );
        }
        recovered = false;
        seed = { kind: same?'continue':'stage', owner: ledger.tasks[i - 1].sessionId!, runId: previous.id, head: previous.head };
        Object.assign(grant.tasks[i], {
          ...(same ? {lastId:previous.id} : {}),
          candidateId: seed.runId,
          candidateHead: seed.head,
          sessionId: ledger.tasks[i].sessionId,
        });
      }
      for (;;) {
        this.guard();
        this.budget(i);
        if (this.paused) await this.gate('stage', true, tr('后续工作已暂停。'));
        const task = grant.tasks[i];
        this.event('stage', tr('正在执行阶段') + ' ' + (i + 1) + ' / ' + grant.tasks.length + ' · ' + task.title);
        this.ctx.persist();
        await this.ctx.dispatch(task, i, seed);
        this.guard();
        if (!ledger.tasks[i].roundId) throw Error(ledger.tasks[i].message);
        const r = await this.verified(i);
        const assessment = assessRound(r);
        this.event('decision', assessment.reason, r);
        if (
          (assessment.kind === 'passed' || assessment.kind === 'unchecked') &&
          r.head &&
          r.phase === 'pending' &&
          r.verification !== 'failed' &&
          r.verification !== 'cancelled'
        ) {
          p.done.push(task.taskId);
          ledger.tasks[i].resultHead = r.head;
          this.ctx.persist();
          break;
        }
        if (assessment.kind !== 'repair' && assessment.kind !== 'handoff')
          throw Error(assessment.reason || blocked().message);
        seed = await this.nextAttempt(i, r, assessment.kind, assessment.signature);
      }
    }
  }
}
