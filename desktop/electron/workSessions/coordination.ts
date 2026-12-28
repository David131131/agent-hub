import { GoalRunner, newProgress } from '../goals/runner.js';
import { goalNotice, GoalActivity } from '../goals/notice.js';
import type { GoalAction } from '../../src/shared/goals.js';
import { tr } from '../../src/i18n/index.js';
import { FileChecks } from '../../../src/core/verification.js';
import { randomUUID } from 'node:crypto';
import { inspectRepairSource, type RepairSource } from '../../../src/core/desktopRepair.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { BudgetExceeded, type TurnLimit } from '../../../src/core/usageStore.js';
import { reassignDraft } from './reassignment.js';
import type {
  CoordinationGrant,
  CoordinationRecord,
  Reassignment,
  TaskGrant,
} from '../../src/shared/coordination.js';
import type { WorkCommand, WorkState, WorkRound, WorkCombination } from '../../src/shared/workSessions.js';
import type { ProjectSessions } from '../sessions.js';
import { redact } from '../runtime/process.js';
import { coordinationGrant, readLedger, snapshot, writeLedger, type Ledger } from './coordinationStore.js';
import { active, type WorkBook, type StoredWork } from './store.js';
import { groupOwner, inheritedSource } from './groups.js';

export type CoordinationHooks = {
  primaryImage?: import('./assetChecks.js').ApprovedImageFile;
  livePage?: boolean;
  extendedPage?: boolean;
  batchPage?: (input:{root:string;signal:AbortSignal;progress?:(line:string)=>void;extended?:boolean;sources?:ReadonlyMap<string,Uint8Array>}) =>
    Promise<import('../../../src/core/verification.js').Check[]>;
  references?: (member: TaskGrant['member'], signal: AbortSignal) => Promise<import('../../../src/core/mediaTypes.js').Upload[]>;
  confirmBudget?: (used: number, missing: number, label: string, signal: AbortSignal) => Promise<boolean>;
  validate: () => Promise<void>;
  claim: () => void;
};
// Passed only by the coordinator, never parsed from WorkCommand or stored.
export interface Binding extends TurnLimit {
  primaryImage?:CoordinationHooks['primaryImage'];
  livePage?:boolean;
  extendedPage?:boolean;
  batchPage?:CoordinationHooks['batchPage'];
  autonomy?: { kind: 'stage' | 'repair' | 'handoff' | 'continue'; owner: string; runId: string; head: string };
  requireNativeResume?: boolean;
  fileChecks: FileChecks;
  controller: AbortController;
  checkSource: (source: RepairSource) => void;
  round: (r: WorkRound) => void;
  combination: (c: WorkCombination) => void;
  done?: Promise<void>;
}
interface Host {
  projects: ProjectSessions;
  book: (projectKey: string) => WorkBook;
  execute: (dir: string, input: WorkCommand, binding?: Binding) => WorkState;
  notify: (dir: string) => void;
}
const changed = () => Error('项目、授权或绑定版本已改变，请重新核对计划。');
const reason = (error: unknown) =>
  error instanceof Error ? redact(error.message).slice(0, 500) : '协调未完成，请检查工作会话。';

export class Coordinations {
  private running = new Map<string, Job>();
  constructor(private readonly host: Host) {}
  has(dir: string) {
    return this.running.has(dir);
  }
  async start(
    dir: string,
    input: CoordinationGrant,
    hooks: CoordinationHooks,
    draft = false,
  ): Promise<CoordinationRecord> {
    const parsed = coordinationGrant.safeParse(input);
    if (!parsed.success) throw Error('请核对任务、工作版本、调用上限及委托时长。');
    const grant = parsed.data;
    const state = this.host.execute(dir, { type: 'list' });
    const book = this.host.book(state.projectKey);
    if (book.dir !== dir || grant.projectKey !== state.projectKey) throw changed();
    if (this.has(dir) || [...this.running.values()].some((j) => j.book.projectKey === grant.projectKey))
      throw Error('项目已有委托正在执行，请先结束本轮。');
    this.host.projects.assertFree(dir);
    const job = new Job(this.host, book, grant, hooks);
    this.running.set(dir, job);
    const release = () => {
      if (this.running.get(dir) !== job) return;
      this.running.delete(dir);
      this.host.notify(dir);
    };
    try {
      await job.prepare(draft);
    } catch (error) {
      release();
      throw error;
    }
    if (draft) release();
    else job.completion = job.run().finally(release);
    return job.view();
  }
  status(dir: string, id: string): Promise<CoordinationRecord> {
    const job = this.running.get(dir);
    if (job?.ledger.grant.id === id && job.registered) return job.view();
    const state = this.host.execute(dir, { type: 'list' });
    const book = this.host.book(state.projectKey);
    return snapshot(readLedger(book, id), state, book);
  }
  goal(dir: string, queued: boolean) {
    const job = this.running.get(dir);
    return job?.registered && job.ledger.progress ? job.notice(queued) : undefined;
  }
  async control(dir: string, action: GoalAction) {
    const job = this.running.get(dir);
    if (!job?.registered || job.ledger.grant.id !== action.id) throw changed();
    job.control(action);
    if (action.action === 'stop' || action.action === 'takeover') await job.completion;
    return job.view();
  }
  async recover(dir: string, expected: CoordinationRecord, hooks: CoordinationHooks) {
    const state = this.host.execute(dir, { type: 'list' });
    const book = this.host.book(state.projectKey);
    const ledger = readLedger(book, expected.grant.id);
    if (
      book.dir !== dir ||
      !ledger.progress?.canRecover ||
      ledger.progress.revision !== expected.progress?.revision ||
      JSON.stringify(ledger.grant) !== JSON.stringify(expected.grant) ||
      ledger.calls !== expected.calls ||
      this.has(dir) ||
      [...this.running.values()].some((j) => j.book === book) ||
      state.busy ||
      state.warning
    )
      throw changed();
    this.host.projects.assertFree(dir);
    const job = new Job(this.host, book, ledger.grant, hooks, ledger);
    this.running.set(dir, job);
    const release = () => {
      if (this.running.get(dir) === job) {
        this.running.delete(dir);
        this.host.notify(dir);
      }
    };
    try {
      await job.restore();
      job.completion = job.run(true).finally(release);
      return job.view();
    } catch (error) {
      release();
      throw error;
    }
  }
  async reassign(dir: string, input: Reassignment) {
    const state = this.host.execute(dir, { type: 'list' });
    const book = this.host.book(state.projectKey);
    const result = await reassignDraft(book, { ...input }, () => {
      this.host.projects.assertFree(dir);
      const current = this.host.execute(dir, { type: 'list' });
      if (this.has(dir) || current.busy || book.dir !== dir || this.host.book(current.projectKey) !== book)
        throw changed();
      return current;
    });
    this.host.notify(dir);
    return result;
  }
  async stop(dir: string, id: string, taskId?: string) {
    const job = this.running.get(dir);
    if (job?.ledger.grant.id === id) job.stop(taskId);
    const result = await this.status(dir, id);
    if (taskId !== undefined && !result.tasks.some((t) => t.taskId === taskId)) throw Error('找不到该委托任务。');
    return result;
  }
  stopAll() {
    for (const job of this.running.values()) job.stop();
  }
}

class Job {
  readonly ledger: Ledger;
  completion?: Promise<void>;
  private readonly files = new FileChecks();
  private readonly controllers: AbortController[];
  private readonly combining = new AbortController();
  private expired = false;
  private runner?: GoalRunner;
  private budgetPending = false;
  private activity = new GoalActivity();
  private monitor?: ReturnType<typeof setInterval>;
  private quiet() {
    const p = this.ledger.progress;
    return this.activity.sample(p?.state === 'running' && !this.budgetPending ? this.round(p.current) : undefined);
  }
  private readonly tick = performance.now();
  private readonly wall = Date.now();
  private timer?: ReturnType<typeof setTimeout>;
  private persisted = false;
  get registered() {
    return this.persisted;
  }
  private groupId?: string;
  private get dir() {
    return this.book.dir;
  }
  constructor(
    private readonly host: Host,
    readonly book: WorkBook,
    private readonly grant: CoordinationGrant,
    private readonly hooks: CoordinationHooks,
    restore?: Ledger,
  ) {
    const primary = grant.strategy==='continue' ? grant.tasks[0].sessionId ?? randomUUID() : undefined;
    this.ledger = restore ?? {
      grant,
      phase: 'running',
      message: '正在核对计划与会话',
      calls: 0,
      started: Date.now(),
      tasks: grant.tasks.map((t, i) => ({
        taskId: t.taskId,
        sessionId: primary ?? t.sessionId ?? randomUUID(),
        phase: 'queued',
        message: i > 0 && grant.afterFirst ? '等待上游新候选' : '等待派发',
      })),
    };
    this.controllers = grant.tasks.map(() => new AbortController());
    if (grant.autonomy) {
      this.ledger.originalTasks ??= structuredClone(grant.tasks);
      this.ledger.progress ??= newProgress();
      this.runner = new GoalRunner({
        ledger: this.ledger,
        book,
        state: () => this.state(),
        snapshot: () => this.view(),
        persist: () => this.save(),
        stopped: (i) => this.combining.signal.aborted || this.controllers[i].signal.aborted,
        check: () => this.check(),
        dispatch: (task, i, seed) => this.dispatch(task, i, seed),
      });
    }
  }
  notice(queued: boolean) {
    const round = this.round(this.ledger.progress!.current);
    return {
      id: this.grant.id,
      entry: goalNotice(this.dir, this.ledger, round, queued, this.budgetPending, this.quiet()),
    };
  }
  control(action: GoalAction) {
    if (!this.runner || action.revision !== this.ledger.progress?.revision || this.ledger.ended) throw changed();
    if (action.action === 'stop' || action.action === 'takeover') return this.stop();
    this.runner.control(action);
  }
  private armTimer() {
    this.timer = setTimeout(
      () => {
        this.expired = true;
        this.stop();
      },
      Math.max(0, this.grant.expiresAt - Date.now()),
    );
    this.timer.unref();
    if (this.runner) {
      this.monitor = setInterval(() => {
        const prior = this.activity.quiet;
        if (this.quiet() !== prior) this.host.notify(this.dir);
      }, 30_000);
      this.monitor.unref();
    }
  }
  async restore() {
    const p = this.ledger.progress!;
    this.check();
    await this.hooks.validate();
    this.checkSource(await inspectRepairSource(this.dir, undefined, 'coordination'));
    const record = await this.view();
    if (
      record.tasks
        .slice(0, p.current)
        .some(
          (t) =>
            t.evidence !== 'current' ||
            t.round?.phase !== 'pending' ||
            t.round.verification === 'failed' ||
            t.round.verification === 'cancelled',
        ) ||
      this.ledger.tasks
        .slice(p.current)
        .some((t) => !t.sessionId || this.book.entries.get(t.sessionId)?.session.rounds.length !== 0)
    )
      throw changed();
    this.combining.signal.throwIfAborted();
    this.host.projects.assertFree(this.dir, true);
    this.check();
    await this.hooks.validate();
    this.check();
    this.combining.signal.throwIfAborted();
    this.ledger.phase = 'running';
    this.persisted = true;
    this.armTimer();
  }
  private state() {
    const state = this.host.execute(this.dir, { type: 'list' });
    if (state.projectKey !== this.book.projectKey || this.host.book(state.projectKey) !== this.book)
      throw changed();
    return state;
  }
  view() {
    return snapshot(this.ledger, this.state(), this.book);
  }
  private save() {
    writeLedger(this.book, this.ledger);
    this.host.notify(this.dir);
  }
  private finish(phase: Ledger['phase'], message: string) {
    clearTimeout(this.timer);
    clearInterval(this.monitor);
    for (const [i, task] of this.ledger.tasks.entries()) task.resultHead = this.round(i)?.head;
    if (this.runner && (phase === 'failed' || phase === 'stopped')) {
      for (const row of this.ledger.tasks)
        if (!row.roundId && row.phase === 'queued') {
          row.phase = 'stopped';
          row.message = '已停止，未派发。';
        }
    }
    if (phase !== 'draft')
      this.runner?.finish(phase === 'completed' ? 'review' : phase === 'failed' ? 'failed' : 'stopped', message);
    Object.assign(this.ledger, { phase, message: message.slice(0, 950), ended: Date.now() });
    try {
      this.save();
    } catch {
      this.book.warning = '未能保存协调结果，请核对本机工作会话和用量。';
    }
  }
  stop(taskId?: string) {
    let index = taskId === undefined ? -1 : this.grant.tasks.findIndex((t) => t.taskId === taskId);
    if (taskId !== undefined && index < 0) throw Error('找不到该委托任务。');
    if (this.runner) {
      if (index >= 0 && index < this.ledger.progress!.current) return;
      index = -1;
      this.runner.cancel();
    }
    if (index >= 0 && this.round(index)?.ended) return;
    if (index < 0) this.combining.abort();
    this.controllers.forEach((controller, i) => {
      if (index >= 0 && i !== index) return;
      controller.abort();
      const t = this.ledger.tasks[i];
      if (!t.roundId) {
        t.phase = 'stopped';
        t.message = '已停止，未派发。';
      }
    });
    if (this.persisted) this.host.notify(this.dir);
  }
  private round(i: number) {
    const { sessionId, roundId } = this.ledger.tasks[i];
    return this.book.entries.get(sessionId!)?.session.rounds.find((r) => r.id === roundId);
  }
  private check() {
    assertProject(this.dir, this.grant.projectKey);
    if (this.host.projects.states.find((s) => s.path === this.dir)?.conversationId !== this.grant.conversationId)
      throw changed();
    if (this.grant.expiresAt > this.ledger.started + this.grant.minutes * 60000) throw changed();
    if (
      this.runner &&
      (Date.now() < this.wall - 2000 || this.wall + performance.now() - this.tick >= this.grant.expiresAt)
    )
      throw Error(tr('时间已变化或委托已到期，请重新确认。'));
    if (Date.now() >= this.grant.expiresAt) throw Error('委托已到期，请重新确认。');
  }
  private checkSource = (source: RepairSource) => {
    if (source.key !== this.grant.projectKey || source.base !== this.grant.base || source.ref !== this.grant.ref)
      throw changed();
  };
  private rows(state: WorkState, draft: boolean) {
    const group = groupOwner(this.book)?.group;
    const assignments = this.grant.strategy==='continue' ? this.grant.tasks.slice(0,1) : this.grant.tasks;
    const rows = assignments.map((task, i): StoredWork => {
      const member = state.members.find((m) => m.id === task.member && m.fingerprint === task.fingerprint);
      if (!member || member.blocked || (!draft && task.liveInput && !member.liveInput))
        throw Error('成员、模型或能力已改变，请重新选择。');
      const id = this.ledger.tasks[i].sessionId!;
      const row = this.book.entries.get(id);
      if (!task.sessionId) {
        if (row) throw changed();
        return {
          projectKey: this.book.projectKey,
          session: { id, member, title: task.title.slice(0, 80), draft: '', rounds: [], updated: Date.now() },
        };
      }
      const s = row?.session;
      const last = s?.rounds.at(-1);
      if (
        !row ||
        !s ||
        (s.forkedFrom && !s.candidateId) ||
        s.member.id !== task.member ||
        s.member.fingerprint !== task.fingerprint ||
        last?.id !== task.lastId ||
        s.candidateId !== task.candidateId ||
        s.rounds.find((r) => r.id === s.candidateId)?.head !== task.candidateHead ||
        (last && active(last)) ||
        (!draft &&
          ((state.sessions.find((t) => t.id === id)?.blocked &&
            !(i === 1 && this.grant.afterFirst && group?.ids[1] === id && !s.candidateId)) ||
            (row.base && (row.base !== this.grant.base || row.ref !== this.grant.ref))))
      )
        throw changed();
      if (!draft && i === 1 && this.grant.afterFirst && (s.candidateId || row.checkout))
        throw Error('依赖任务需要没有候选和原生线程的接收会话。');
      return row;
    });
    if (!draft) {
      if (this.runner && rows.some((r) => group?.ids.includes(r.session.id))) throw changed();
      if (!this.runner && rows.length === 2 && group) {
        if (
          group.ids.some((id, i) => rows[i].session.id !== id) ||
          group.transfer ||
          group.afterFirst !== this.grant.afterFirst ||
          (!group.afterFirst && inheritedSource(this.book, group, rows[1].session))
        )
          throw Error('请先结束已有协作组，或选用相同顺序与依赖的两位成员。');
        this.groupId = group.id;
      }
      if (rows.length === 1 && group?.ids.includes(rows[0].session.id)) {
        if (group.transfer || inheritedSource(this.book, group, rows[0].session))
          throw Error('此会话存在未处理的转交或依赖，请先在组内核对。');
        this.groupId = group.id;
      }
    }
    return rows;
  }
  async prepare(draft: boolean) {
    const { grant, ledger, book } = this;
    this.check();
    if (!draft) {
      this.checkSource(await inspectRepairSource(this.dir, undefined, 'coordination'));
      for (const task of grant.tasks)
        if (task.candidateId) {
          const source = await inspectRepairSource(this.dir, task.candidateId, task.sessionId);
          this.checkSource(source);
          if (
            source.head !== task.candidateHead ||
            source.candidateKey !== book.entries.get(task.sessionId!)?.candidateKey
          )
            throw changed();
        }
    }
    this.combining.signal.throwIfAborted();
    this.check();
    this.host.projects.assertFree(this.dir, true);
    const rows = this.rows(this.state(), draft);
    const drafts = rows.map((r, i) => {
      const prompts = draft && grant.strategy==='continue' ? grant.tasks.map(t=>t.prompt) : [grant.tasks[i].prompt];
      return [r.session.draft, ...prompts].filter(Boolean).join('\n\n');
    });
    if (draft && drafts.some((t) => t.length > 16000)) throw Error('追加后草稿超出 16000 字，请先整理原草稿。');
    // The exclusive record precedes the shared plan claim. A crash or exception
    // at either boundary can leave an interrupted plan, never a second writer.
    writeLedger(book, ledger, true);
    this.persisted = true;
    try {
      this.hooks.claim();
      for (const [i, row] of rows.entries()) {
        if (draft) {
          const before = row.session.draft;
          row.session.draft = drafts[i];
          try {
            book.save(row);
          } catch (e) {
            row.session.draft = before;
            throw e;
          }
          for(const item of ledger.tasks) if(item.sessionId===row.session.id)
            item.message = '已追加到工作会话草稿，尚未发送。';
        } else if (!grant.tasks[i].sessionId) book.save(row);
      }
      if (draft) {
        delete ledger.progress;
        this.finish('draft', '已保留原草稿并追加分工，未调用成员。');
        return;
      }
      if (!this.runner && rows.length === 2 && !this.groupId) {
        const [a, b] = rows.map((r) => r.session);
        const view = this.host.execute(
          this.dir,
          {
            type: 'invite',
            projectKey: grant.projectKey,
            id: a.id,
            peerId: b.id,
            afterFirst: grant.afterFirst,
            tasks: [grant.tasks[0].title, grant.tasks[1].title],
            versions: [a.candidateId ?? null, b.candidateId ?? null],
          },
          this.binding(this.combining),
        );
        this.groupId = view.groups![0].id;
      }
      this.armTimer();
      ledger.message = '正在执行已授权的分工';
      this.save();
    } catch (e) {
      for (const task of ledger.tasks) {
        task.phase = 'blocked';
        task.message = '初始化未完成，请核对会话。';
      }
      this.finish('failed', reason(e));
      throw e;
    }
  }

  private binding(controller: AbortController, index?: number): Binding {
    const { signal } = controller;
    const { grant, ledger } = this;
    const guard = () => {
      signal.throwIfAborted();
      this.check();
      if (ledger.ended) throw changed();
    };
    // An acknowledgement only covers this particular next dispatch. Never
    // authorise later calls, or count a cancelled confirmation as a model turn.
    const over = () => !!grant.tokenAlert && (ledger.reportedTokens ?? 0) >= grant.tokenAlert;
    return {
      grantId: grant.id,
      primaryImage:this.hooks.primaryImage,
      batchPage:this.hooks.batchPage,
      livePage:this.hooks.livePage,
      extendedPage:this.hooks.extendedPage,
      fileChecks: this.files,
      beforeTurn: async () => {
        guard();
        if (this.runner) {
          await this.runner.beforeDispatch();
          guard();
        }
        if (ledger.calls >= grant.callLimit) throw new BudgetExceeded(grant.callLimit, 0, 'grant');
        if (!over()) return;
        let proceed;
        this.budgetPending = true;
        this.host.notify(this.dir);
        try {
          proceed = await this.hooks.confirmBudget?.(
            ledger.reportedTokens!,
            ledger.unreportedCalls ?? 0,
            grant.tasks[index!].label,
            signal,
          );
        } finally {
          this.budgetPending = false;
          this.host.notify(this.dir);
        }
        guard();
        if (!proceed) {
          if (ledger.progress) ledger.progress.decision = 'budget';
          throw Error('已取消后续调用。可缩小工作范围后再发起。');
        }
        if (this.runner) await this.runner.beforeDispatch();
        return true;
      },
      onUsage: (tokens) => {
        if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 0)
          ledger.unreportedCalls = (ledger.unreportedCalls ?? 0) + 1;
        else ledger.reportedTokens = Math.min(Number.MAX_SAFE_INTEGER, (ledger.reportedTokens ?? 0) + tokens);
        try {
          this.save();
        } catch {
          this.book.warning = '用量汇总未能保存，请核对用量中心。';
        }
      },
      controller,
      checkSource: this.checkSource,
      validate: async () => {
        guard();
        // Validation is read-only. Stop waiting for it immediately on exit or
        // cancellation. A late reply must never wake an old grant.
        let stop!: () => void;
        const cancelled = new Promise<never>((_, reject) => {
          stop = () => reject(signal.reason);
          signal.addEventListener('abort', stop, { once: true });
        });
        try {
          await Promise.race([this.hooks.validate(), cancelled]);
          guard();
        } finally {
          signal.removeEventListener('abort', stop);
        }
      },
      reserve: (acknowledged = false) => {
        // A parallel worker may have finished during asynchronous revalidation.
        if (ledger.progress && ledger.progress.state !== 'running') throw changed();
        if (over() && !acknowledged) throw Error('委托已达到用量提醒值，请核对后重新确认。');
        guard();
        if (ledger.calls >= grant.callLimit) throw new BudgetExceeded(grant.callLimit, 0, 'grant');
        ledger.calls++;
        // A durable reservation must precede the call. Do not invoke UI callbacks
        // between the final signal check and handing control to the adapter.
        try {
          writeLedger(this.book, ledger);
        } catch (e) {
          ledger.calls--;
          throw e;
        }
        queueMicrotask(() => this.host.notify(this.dir));
        return () => {
          ledger.calls--;
          this.save();
        };
      },
      round: (r) => {
        guard();
        if (index === undefined || ledger.tasks[index].roundId) throw changed();
        if (grant.autonomy) r.goalStage = { id: grant.id, index };
        ledger.tasks[index].roundId = r.id;
        writeLedger(this.book, ledger);
      },
      combination: (c) => {
        guard();
        if (
          !grant.combine ||
          ledger.combination ||
          ledger.tasks.some((t, i) => t.roundId !== c.inputs[i] || this.round(i)?.head !== c.heads[i])
        )
          throw changed();
        ledger.combination = c;
        writeLedger(this.book, ledger);
      },
    };
  }
  private async dispatch(task: TaskGrant, i: number, seed?: Binding['autonomy']) {
    const { grant, ledger } = this;
    const t = ledger.tasks[i];
    const binding = this.binding(this.controllers[i], i);
    try {
      binding.autonomy = seed;
      binding.requireNativeResume =
        (seed?.kind === 'repair'||seed?.kind==='continue') && this.book.entries.get(t.sessionId!)?.session.member.resume === 'native';
      await binding.validate();
      if (this.runner && ledger.progress?.state === 'pausing') {
        await this.runner.beforeDispatch();
        await binding.validate();
      }
      if (!this.runner && grant.afterFirst && i === 1) {
        const source = this.round(0);
        if (
          !source?.head ||
          source.id !== this.book.entries.get(ledger.tasks[0].sessionId!)?.session.candidateId ||
          !this.success(0)
        )
          throw Error('尚无有效的上游候选。');
      }
      // Re-open only the originals authorized for this actual recipient.
      // Repair/continue runs use the same verified native thread, without
      // appending another copy of all attachment bytes to its context.
      const files = this.hooks.references && seed?.kind !== 'repair' && seed?.kind !== 'continue'
        ? await this.hooks.references(task.member, binding.controller.signal) : undefined;
      if (files) await binding.validate();
      this.host.execute(
        this.dir,
        {
          type: 'run',
          ...(files?.length && { files }),
          projectKey: grant.projectKey,
          id: t.sessionId!,
          groupId: this.groupId,
          fingerprint: task.fingerprint,
          lastId: task.lastId,
          candidateId: seed && seed.kind !== 'repair' && seed.kind !== 'continue' ? undefined : task.candidateId,
          liveInput: task.liveInput,
          text: task.prompt,
        },
        binding,
      );
      await binding.done;
    } catch (error) {
      if (binding.done) await binding.done;
      t.phase = binding.controller.signal.aborted ? 'stopped' : 'blocked';
      t.message = t.phase === 'stopped' ? '已停止，未派发。' : reason(error);
    } finally {
      this.host.notify(this.dir);
    }
  }
  private success(i: number) {
    const r = this.round(i);
    return (
      !this.controllers[i].signal.aborted &&
      r?.ended &&
      r.phase === 'pending' &&
      r.head &&
      r.verification !== 'failed' &&
      r.verification !== 'cancelled'
    );
  }
  private async combine() {
    const { grant, ledger } = this;
    const binding = this.binding(this.combining);
    ledger.phase = 'combining';
    ledger.message = '正在核对并组合两个版本';
    this.save();
    await binding.validate();
    const [a, b] = ledger.tasks;
    this.host.execute(
      this.dir,
      {
        type: 'combine',
        projectKey: grant.projectKey,
        id: a.sessionId!,
        groupId: this.groupId!,
        versions: [a.roundId!, b.roundId!],
      },
      binding,
    );
    await binding.done;
  }
  async run(recovered = false) {
    const { grant, ledger } = this;
    if (this.runner) {
      try {
        await this.runner.run(recovered);
        this.finish('completed', tr('阶段已完成，请核对最终版本和未验证项。'));
      } catch (e) {
        this.finish(
          !this.expired && (this.combining.signal.aborted || this.controllers.some((c) => c.signal.aborted))
            ? 'stopped'
            : 'failed',
          this.expired
            ? tr('委托已到期，未继续派发。')
            : this.combining.signal.aborted
              ? tr('持续开发已停止。')
              : reason(e),
        );
      }
      return;
    }
    try {
      if (grant.afterFirst) {
        await this.dispatch(grant.tasks[0], 0);
        const downstream = ledger.tasks[1];
        if (this.success(0)) await this.dispatch(grant.tasks[1], 1);
        else if (downstream.phase === 'queued') {
          downstream.phase = 'blocked';
          downstream.message = '上游未产生有效的新候选，依赖任务未派发。';
        }
      } else await Promise.all(grant.tasks.map((t, i) => this.dispatch(t, i)));
      if (grant.combine && ledger.tasks.every((_, i) => this.success(i))) await this.combine();
      const stopped =
        this.combining.signal.aborted ||
        ledger.tasks.some((t, i) => t.phase === 'stopped' || this.round(i)?.phase === 'stopped');
      const fail = ledger.tasks.findIndex((_, i) => !this.success(i));
      if (this.expired) this.finish('stopped', '委托已到期，已停止后续派发。请核对在途结果。');
      else if (stopped) this.finish('stopped', '部分或全部工作已停止，已完成的候选仍保留。');
      else if (fail >= 0) this.finish('failed', this.round(fail)?.message ?? ledger.tasks[fail].message);
      else if (grant.combine && ledger.combination?.phase !== 'pending')
        this.finish('failed', ledger.combination?.message ?? '组合未完成。');
      else this.finish('completed', ledger.combination?.message ?? '已生成候选，请核对检查结果并审阅。');
    } catch (e) {
      this.finish(this.combining.signal.aborted ? 'stopped' : 'failed', reason(e));
    }
  }
}
