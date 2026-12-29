import { observedCheckout } from './progress.js';
import { appendSelection, draftChanged, reviewDestination, sourceChanged, type ReviewAppend } from '../../src/shared/reviewTransfer.js';
import { sessionTitle } from '../../src/shared/sessionTitle.js';
import type { CoordinationGrant, CoordinationRecord, Reassignment } from '../../src/shared/coordination.js';
import { Coordinations, type Binding, type CoordinationHooks } from './coordination.js';
import { checkAgain, pinCandidate } from './recheck.js';
import type { Upload } from '../../../src/core/mediaTypes.js';
import { acceptsReference, resourceOnly } from '../../../src/core/references/capabilities.js';
import { approvedCopy } from './assetChecks.js';
import { checkFiles } from '../../../src/core/attachments.js';
import { combine, prepareCombination } from './combine.js';
import { checkTransfer, editGroup, groupOwner, groupView, inheritedSource } from './groups.js';
import { providerId } from '../../../src/core/registry.js';
import type { WorkProgress } from '../../src/shared/workSessions.js';
import { randomUUID } from 'node:crypto';
import { newRunId } from '../../../src/core/executor.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { deliveryRecord } from '../../../src/core/review.js';
import { hubStageUsage } from '../../../src/core/validation915/usage.js';
import { usageTotals } from '../../../src/core/usage.js';
import { checkBudget, dailyBudget, usageReport } from '../../../src/core/usageStore.js';
import type { WorkCommand, WorkRound, WorkState, WorkSession } from '../../src/shared/workSessions.js';
import type { ProjectSessions } from '../sessions.js';
import { redact } from '../runtime/process.js';
import { readLedger } from './coordinationStore.js';
import { goalNotice } from '../goals/notice.js';
import { active, WorkBook, workCommand, type StoredWork } from './store.js';
import type { Guide } from './guidance.js';
import { perform, targets, type WorkTarget } from './worker.js';

type Confirm = (dir: string, detail: string, signal: AbortSignal) => Promise<boolean>;
type Live = {
  key: string;
  id: string;
  dir: string;
  controller: AbortController;
  session: WorkSession;
  guide?: Guide;
  combination?: boolean;
  group?: string;
  role?: 'A' | 'B';
};
const stale = () => Error('工作会话、项目或候选已改变，请刷新后重试。');

/** Derive a handoff locally. Never trust renderer-supplied paths, summaries or native IDs. */
function sourceNotes(round: WorkRound) {
  const files = round.files.slice(0, 10).map(name => redact(name).replace(/\s+/g, ' ').slice(0, 110));
  const missed = round.checks.filter(c => c.state !== 'passed');
  const checks = missed.slice(0, 8).map(c => redact(c.name).slice(0, 65) + ' ' + c.state);
  const passed = round.checks.length - missed.length;
  return [
    '来源版本 ' + round.head?.slice(0, 12),
    files.length && '已改动 ' + JSON.stringify(files),
    round.checks.length && '上轮检查 ' + passed + '/' + round.checks.length + ' 通过' +
      (checks.length ? '，需核对 ' + JSON.stringify(checks) : '') +
      (missed.length > checks.length ? '（仅列前 8 项）' : ''),
  ].filter(Boolean).join('\n');
}

function pinnedSource(book: WorkBook, pin: NonNullable<WorkSession['forkedFrom']>, fingerprint: string) {
  const source = book.entries.get(pin.sessionId);
  const round = source?.session.rounds.at(-1);
  if (!source || !round || source.session.forkedFrom || source.session.member.engine !== 'native' ||
      groupOwner(book)?.group?.ids.includes(pin.sessionId) ||
      source.session.member.fingerprint !== fingerprint || source.session.candidateId !== pin.candidateId ||
      round.id !== pin.candidateId || round.head !== pin.head || !round.ended || round.phase !== 'pending' ||
      reconcile(book, source, true).blocked) throw stale();
  return { owner: pin.sessionId, runId: pin.candidateId, head: pin.head, summary: sourceNotes(round) };
}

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
  private readonly coordination: Coordinations;
  private books = new Map<string, WorkBook>();
  private jobs = new Map<string, Live>();
  private readonly rechecking = new Map<string, NonNullable<WorkState['rechecking']>>();
  onChange?: (dir: string, completed?: WorkSession) => void;
  constructor(
    private readonly projects: ProjectSessions,
    private readonly confirm: Confirm,
  ) {
    this.projects.consultations.checkReviewSource = (dir, source) => {
      const state = this.command(dir, { type:'list' });
      const session = reviewDestination(state, source);
      if (session.rounds.at(-1)?.id !== source.candidateId || state.busy || this.isCoordinating(dir))
        throw Error(sourceChanged);
    };
    this.coordination = new Coordinations({
      projects,
      book: (key) => {
        const book = this.books.get(key);
        if (!book) throw stale();
        return book;
      },
      execute: (dir, action, binding) => this.execute(dir, action, binding),
      notify: (dir) => this.notify(dir),
    });
  }
  savedGoals(dir:string,cid:string,ids:Map<string,string>) {
    if(!ids.size || this.isCoordinating(dir)) return [];
    const book=this.books.get(this.command(dir,{type:'list'}).projectKey);
    if(!book || book.dir!==dir) return [];
    return Array.from(ids).flatMap(([id,mid])=>{
      try {
        const ledger=readLedger(book,id);
        const p=ledger.progress;
        if(!p || ledger.grant.conversationId!==cid || ledger.grant.messageId!==mid) return [];
        const t=ledger.tasks[p.current];
        const session=book.entries.get(t.sessionId!)?.session;
        const r=session?.rounds.find(round=>round.id===t.roundId);
        if(p.state==='review' && (!r || r.id!==session?.candidateId)) return [];
        const n=goalNotice(dir,ledger,r);
        return n ? [{...n,at:ledger.ended??p.events.at(-1)?.at??ledger.started}] : [];
      } catch { return []; }
    });
  }
  activeGoal(dir:string) {
    const pending=this.coordination.goal(dir,false);
    return pending?.entry?.kind==='assistance' && pending.entry.sessionId &&
      this.searchStatus(dir,pending.entry.sessionId)!=='waiting' ? this.coordination.goal(dir,true) : pending;
  }
  // A repair or handoff replaces the task's visible round. Preserve only
  // earlier attempts belonging to this exact grant for the usage breakdown.
  priorChecks(dir: string, record: CoordinationRecord) {
    const rounds: {member: WorkSession['member']['id']; round: WorkRound}[] = [];
    const book = this.books.get(record.grant.projectKey);
    if (!book || book.dir !== dir || !record.progress) return rounds;
    const seen = new Set(record.tasks.map(t => t.round?.id));
    for (const event of record.progress.events) {
      if (event.kind !== 'decision' || !event.roundId || !event.sessionId || seen.has(event.roundId)) continue;
      const session = book.entries.get(event.sessionId)?.session;
      const round = session?.rounds.find(r => r.id === event.roundId);
      const stage = round?.goalStage;
      if (!round?.ended || !session || session.member.id !== event.member || round.head !== event.head ||
          !stage || stage.id !== record.grant.id || record.grant.tasks[stage.index]?.taskId !== event.taskId) continue;
      rounds.push({member:session.member.id,round});
      seen.add(round.id);
    }
    return rounds;
  }
  controlGoal(dir:string,action:import('../../src/shared/goals.js').GoalAction) {
    return this.coordination.control(dir,action);
  }
  recoverGoal(dir:string,record:CoordinationRecord,hooks:CoordinationHooks) {
    return this.coordination.recover(dir,record,hooks);
  }
  isCoordinating(dir: string) {
    return this.coordination.has(dir);
  }
  startCoordination(dir: string, grant: CoordinationGrant, hooks: CoordinationHooks, draft = false): Promise<CoordinationRecord> {
    return this.coordination.start(dir, grant, hooks, draft);
  }
  async coordinationStatus(dir: string, id: string): Promise<CoordinationRecord> {
    return this.coordination.status(dir, id);
  }
  async reassignCoordination(dir: string, input: Reassignment): Promise<CoordinationRecord> {
    return this.coordination.reassign(dir, input);
  }
  async stopCoordination(dir: string, id: string, taskId?: string): Promise<CoordinationRecord> {
    return this.coordination.stop(dir, id, taskId);
  }
  stopAllCoordinations() {
    this.coordination.stopAll();
  }
  searchStatus(dir:string,id:string){
    for(const job of this.jobs.values()) if(job.dir===dir && job.id===id){
      const round=job.session.rounds.at(-1);
      if(round?.phase==='confirming'||round?.awaitingApproval)return 'waiting' as const;
      if(round?.live?.stage==='queued')return 'queued' as const;
      if(round?.phase==='waiting'){
        // Waiting on the native concurrency limit does not require user action.
        const request=this.projects.states.find(s=>s.path===dir)?.requests?.find(r=>r.repairId===round.id);
        return !request?'queued' as const:request.phase==='waiting'?'waiting' as const:'running' as const;
      }
      return 'running' as const;
    }
  }
  editorActivity(dir: string, target: { sessionId: string; runId: string }) {
    const job = this.jobs.get(target.runId);
    const round = job?.session.rounds.at(-1);
    if (!job || job.dir !== dir || job.id !== target.sessionId || job.controller.signal.aborted ||
        job.combination || round?.id !== target.runId || round.ended || round.phase !== 'running' ||
        round.awaitingApproval || round.live?.stage !== 'executing') return;
    return observedCheckout(round);
  }
  progress() {
    const live: Record<string, WorkProgress> = {};
    for (const [requestId, { dir, id, session, combination, role }] of this.jobs) {
      const entry = {
        id,
        requestId,
        title: role ? role + ' · ' + session.title : session.title,
        member: session.member.id,
        message: combination ? '正在检查协作组合' : (session.rounds.at(-1)?.message ?? ''),
      };
      if (!live[dir]) live[dir] = entry;
      else (live[dir].others ??= []).push(entry);
    }
    return live;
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
      if (book.dir === dir && !this.isCoordinating(dir) && !this.projects.hasWorkSession(dir)) this.books.delete(key);
  }
  private async appendReview(dir: string, action: ReviewAppend): Promise<WorkState> {
    const validate = () => {
      const source = this.projects.consultations.reviewSelection(dir, action);
      const state = this.command(dir, { type: 'list' });
      const book = this.books.get(action.projectKey);
      const row = book?.entries.get(action.id);
      if (!book || !row || book.dir !== dir) throw Error(sourceChanged);
      // A running next round can retain its preceding candidate. Never write to
      // that round's input or steering channel, even when live input is enabled.
      const current = reconcile(book, row, true);
      reviewDestination({ ...state, sessions: [current] }, source);
      if (current.draft !== action.expectedDraft) throw Error(draftChanged);
      return { book, row };
    };
    const { book, row } = validate();
    const next = appendSelection(action.expectedDraft, action.text);
    await pinCandidate(dir, row, action.candidateId, action.head);
    // Git checks yield. Rebind the discussion, roster, proposal and draft before the atomic write.
    const latest = validate();
    if (latest.book !== book || latest.row !== row) throw Error(sourceChanged);
    const s = row.session;
    s.draft = next;
    try {
      book.save(row);
    } catch (error) {
      s.draft = action.expectedDraft;
      throw error;
    }
    this.notify(dir);
    return this.command(dir, { type: 'list' });
  }

  async request(dir: string, input: WorkCommand): Promise<WorkState> {
    if (input.type === 'appendReview') {
      const action = workCommand.parse(input);
      if (action.type !== 'appendReview') throw stale();
      return this.appendReview(dir, action);
    }
    if (input.type === 'recheck' || input.type === 'revalidate' || input.type === 'pinReview') {
      const action = workCommand.parse(input);
      const state = this.command(dir, { type: 'list' });
      if ((action.type !== 'recheck' && action.type !== 'revalidate' && action.type !== 'pinReview') ||
          state.projectKey !== action.projectKey ||
          state.busy || this.isCoordinating(dir)) throw stale();
      const book = this.books.get(action.projectKey);
      const row = book?.entries.get(action.id);
      const round = row?.session.rounds.at(-1);
      if (!book || !row || !round || !round.ended || round.id !== action.candidateId ||
          round.head !== action.head || row.session.candidateId !== round.id || reconcile(book, row, true).blocked)
        throw stale();
      if (action.type === 'pinReview') {
        await pinCandidate(dir, row, round.id, action.head);
        if (book.entries.get(action.id) !== row || row.session.rounds.at(-1) !== round) throw stale();
        return this.command(dir, { type: 'list' });
      }
      if (action.type === 'revalidate' && (groupOwner(book)?.group?.ids.includes(action.id) ||
          round.phase !== 'pending' || !round.checkPlan || round.verification !== 'failed')) throw stale();
      if (action.type === 'revalidate' && (row.session.rounds.length >= 100 ||
          Buffer.byteLength(JSON.stringify(row, null, 2)) > 6 * 1024 * 1024))
        throw Error('会话过长，无法另建审阅记录。请先新开工作会话。');
      const controller = new AbortController();
      const claim = this.projects.claimWork(dir, controller);
      const progress: NonNullable<WorkState['rechecking']> = { candidateId: round.id, head: action.head, stage: '核对候选版本', started: Date.now() };
      this.rechecking.set(action.projectKey, progress);
      this.notify(dir);
      try {
        const checked = await checkAgain(this.projects, dir, row, round, action.head, claim.conversationId, controller.signal,
          stage => {
            progress.stage = stage;
            this.notify(dir);
          }, action.type === 'revalidate', value => {
            progress.checkProgress = value;
            if (!controller.signal.aborted && value) this.notify(dir);
          });
        controller.signal.throwIfAborted();
        if (book.entries.get(action.id) !== row || row.session.rounds.at(-1) !== round ||
            reconcile(book, row, true).blocked) throw stale();
        if (checked.round) {
          // Preserve all prior evidence, including an earlier diagnostic with different arguments.
          book.save({ ...row, candidateKey: checked.candidateKey, session: {
            ...row.session, candidateId: checked.round.id, updated: Date.now(),
            rounds: [...row.session.rounds, checked.round],
          } });
        } else {
          const previous = round.recheck;
          round.recheck = checked.result;
          try { book.save(row); }
          catch (error) { round.recheck = previous; throw error; }
        }
        displayed.delete(round);
      } finally {
        this.rechecking.delete(action.projectKey);
        claim.release();
        this.notify(dir);
      }
      return this.command(dir, { type: 'list' });
    }
    if (input.type === 'steer') {
      const action = workCommand.parse(input);
      if (action.type !== 'steer') throw stale();
      const live = this.jobs.get(action.requestId);
      if (!live?.guide || live.id !== action.id || live.dir !== dir || live.key !== action.projectKey ||
          live.key !== projectKey(this.projects.previewRoot(dir)) || live.controller.signal.aborted ||
          live.session.member.fingerprint !== action.fingerprint) throw stale();
      await live.guide(action);
      return this.command(dir, { type: 'list' });
    }
    if (input.type === 'offer' || (input.type === 'answer' && input.accept)) {
      const before = this.command(dir, { type: 'list' });
      const book = this.books.get(before.projectKey);
      const group = before.groups?.find((g) => g.id === input.groupId);
      const sourceId = input.type === 'offer' ? input.id : group?.transfer?.from;
      const candidateId = before.sessions.find((s) => s.id === sourceId)?.candidateId;
      if (
        !book ||
        before.projectKey !== input.projectKey ||
        !sourceId ||
        !candidateId ||
        !group?.ids.includes(sourceId)
      )
        throw stale();
      this.projects.assertFree(dir);
      const revision = book.revision;
      await checkTransfer(book, sourceId, candidateId);
      if (book.revision !== revision || this.books.get(book.projectKey) !== book) throw stale();
    }
    return this.command(dir, input);
  }

  command(dir: string, input: WorkCommand): WorkState {
    return this.execute(dir, input);
  }

  private execute(dir: string, input: WorkCommand, binding?: Binding): WorkState {
    const action = workCommand.parse(input);
    if (!binding && this.isCoordinating(dir) && (action.type === 'run' || 'versions' in action))
      throw Error('请先等待当前委托结束，或停止委托后再操作。');
    if (action.type === 'steer' || action.type === 'recheck' ||
        action.type === 'revalidate' || action.type === 'pinReview' || action.type === 'appendReview') throw stale(); // async requests only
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
      if (action.type === 'create' || action.type === 'run' || action.type === 'followUp') throw error;
      warning = '暂时无法核对当前成员和预算，仍可查看记录并保存草稿。';
    }
    const state = (fresh = false): WorkState => {
      const group = groupOwner(book)?.group;
      const sessions = Array.from(book.entries.values(), (row) =>
        reconcile(book, row, fresh || (action.type === 'list' && !this.projects.hasWorkSession(dir))),
      ).sort((a, b) => b.updated - a.updated);
      const groups = group ? [groupView(group, sessions)] : [];
      const parallel =
        group && [...this.jobs.values()].some((j) => j.dir === dir && j.group === group.id && !j.combination);
      if (parallel) for (const s of sessions) if (!group.ids.includes(s.id)) s.blocked = '本项目协作组正在工作。';
      return {
        projectKey: key,
        rechecking: this.rechecking.get(key),
        revision: book.revision,
        warning,
        remaining,
        groups,
        sessions,
        busy:
          w.activity !== 'idle'
            ? '主任务进行中，可先保存下一轮草稿。'
            : this.projects.hasWorkSession(dir) && !parallel
              ? '本项目已有成员在工作。'
              : undefined,
        members: members.map((t) => t.member),
      };
    };
    if (action.type === 'list') return state();
    if (action.type === 'fork') {
      this.projects.assertFree(dir);
      if (this.isCoordinating(dir) || state().busy) throw stale();
      const pin = { sessionId: action.id, candidateId: action.candidateId, head: action.head };
      const source = pinnedSource(book, pin, action.fingerprint);
      if (action.notes != null && (typeof action.notes !== 'string' || action.notes.length>2400)) throw stale();
      const notes = action.notes?.trim() ? '\n\n'+action.notes : '';
      const original = book.entries.get(action.id)!.session;
      const found = members.find(t => t.member.id === original.member.id &&
        t.member.fingerprint === action.fingerprint && !t.member.blocked && t.member.resume === 'native');
      if (!found) throw stale();
      const session: WorkSession = {
        id: randomUUID(), member: found.member, forkedFrom: pin, updated: Date.now(), rounds: [],
        title: sessionTitle('接续 · ' + original.title, 80),
        draft: '继续修改这份候选。请优先检查相关文件，保留已有成果。\n' + source.summary + notes,
      };
      book.save({ projectKey: key, session });
      const result = state();
      result.sessions = [session, ...result.sessions.filter(other => other.id !== session.id)];
      return result;
    }
    if (action.type === 'followUp') {
      // An accepted/undone/discarded checkout is closed. Start a new local
      // conversation on the project, with no inherited checkout or CLI receipt.
      const { source, expectedNote } = action;
      const row = book.entries.get(source.sessionId);
      const last = row?.session.rounds.at(-1);
      if (!row || !last || row.session.candidateId !== source.runId || active(last)) throw stale();
      const { cwd, identity, d } = deliveryRecord(source.runId);
      if (identity !== key || cwd !== dir || d.comparison?.head !== source.head ||
          (source.phase === 'published' ? !d.published : d.published || d.outcome !== source.phase)) throw stale();
      const original = row.session;
      const round = original.rounds.find(r => r.id === source.runId);
      const person = members.find(t => t.member.id === original.member.id &&
        t.member.fingerprint === original.member.fingerprint && t.member.fingerprint === action.fingerprint);
      if (!person || person.member.blocked || !round?.ended || round.head !== source.head ||
          original.member.engine !== person.member.engine) throw stale();
      if (expectedNote !== undefined && original.draft !== expectedNote) throw Error(draftChanged);
      const existing = Array.from(book.entries.values()).find(({session:s}) =>
        s.followUpOf?.sessionId === source.sessionId && s.followUpOf.runId === source.runId &&
        s.followUpOf.phase === source.phase && s.followUpOf.head === source.head &&
        s.member.id === person.member.id && s.member.fingerprint === action.fingerprint &&
        !s.rounds.length && !groupOwner(book)?.group?.ids.includes(s.id));
      if (existing && expectedNote !== undefined && existing.session.draft !== expectedNote) throw Error(draftChanged);
      const session = existing?.session ?? {
        id: randomUUID(), member: person.member, updated: Date.now(), rounds: [],
        title: sessionTitle(original.title + ' · ' + source.head.slice(0, 7), 80),
        draft: expectedNote !== undefined ? original.draft : '', followUpOf: { ...source },
      };
      if (!existing) book.save({ projectKey: key, session });
      const result = state();
      result.sessions = [session, ...result.sessions.filter(s => s.id !== session.id)];
      return result;
    }
    if (action.type === 'create') {
      const found = members.find((t) => t.member.id === action.member && t.member.fingerprint === action.fingerprint);
      if (!found || found.member.blocked) throw stale();
      if (action.suggestion) this.projects.consultations.checkSuggestion(dir,key,action.member,action.suggestion);
      const session: WorkSession = {
        id: randomUUID(),
        title: '新工作会话',
        member: found.member,
        draft: action.suggestion?.text ?? '',
        updated: Date.now(),
        rounds: [],
      };
      book.save({ projectKey: key, session });
      const result = state();
      result.sessions = [session, ...result.sessions.filter((s) => s.id !== session.id)];
      return result;
    }
    if ('versions' in action) {
      if (action.type === 'invite' && [action.id, action.peerId].some(id => {
        const s = book.entries.get(id)?.session;
        return s?.forkedFrom && !s.candidateId;
      })) throw Error('请先在新会话中生成独立候选，再邀请协作。');
      if (action.type !== 'reference') this.projects.assertFree(dir, !!binding);
      editGroup(
        book,
        action,
        Array.from(book.entries.values(), (r) => reconcile(book, r, true)),
        (s) =>
          members.some(
            (t) => t.member.id === s.member.id && t.member.fingerprint === s.member.fingerprint && !t.member.blocked,
          ),
        (owner, group) => {
          const { combo, inputs } = prepareCombination(book, group);
          const controller = binding?.controller ?? new AbortController();
          if (this.jobs.has(combo.id)) throw stale();
          const claim = this.projects.claimWork(dir, controller);
          const before = group.combination;
          group.combination = combo;
          try {
            binding?.combination(combo);
            book.save(owner);
          } catch (e) {
            group.combination = before;
            claim.release();
            throw e;
          }
          this.jobs.set(combo.id, {
            key,
            dir,
            id: owner.session.id,
            controller,
            session: owner.session,
            combination: true,
          });
          const notify = () => {
            book.revision++;
            this.notify(dir);
          };
          notify();
          const done = combine(this.projects, book, owner, claim.conversationId, controller.signal, combo, inputs, notify, binding)
            .catch((error) => {
              combo.message = controller.signal.aborted
                ? '已停止组合，成员候选未改变。'
                : error instanceof Error
                  ? redact(error.message).slice(0, 500)
                  : '组合未完成。';
              combo.phase = controller.signal.aborted
                ? 'stopped'
                : /冲突|改动消失|重叠文件/.test(combo.message)
                  ? 'conflict'
                  : 'failed';
            })
            .finally(() => {
              try {
                book.save(owner);
              } catch {
                book.warning = '组合记录未保存，请核对本地存储。';
              }
              this.jobs.delete(combo.id);
              claim.release();
              notify();
            });
          if (binding) binding.done = done;
        },
        !!binding,
      );
      this.notify(dir);
      return state();
    }
    const row = book.entries.get(action.id);
    if (!row) throw stale();
    const s = row.session;
    const last = s.rounds.at(-1);
    if (action.type === 'run') {
      const group = groupOwner(book)?.group;
      const pair = group?.ids.includes(s.id) ? group : undefined;
      const view = state(true);
      if (pair?.id !== action.groupId || view.sessions.find((m) => m.id === s.id)?.blocked) throw stale();
      const seed=binding?.autonomy;
      const cross=seed && seed.kind!=='repair' && seed.kind!=='continue' ? seed:undefined;
      if(cross && (pair || s.rounds.length || s.candidateId || row.checkout || s.forkedFrom || cross.owner===s.id)) throw stale();
      const maybeSource = cross ?? inheritedSource(book, pair, s);
      const fork = !s.candidateId && s.forkedFrom;
      if (fork && (pair || row.checkout || binding)) throw stale();
      const priorRound = maybeSource && book.entries.get(maybeSource.owner)?.session.rounds.find(r => r.id === maybeSource.runId);
      const inherited = fork ? pinnedSource(book, fork, action.fingerprint)
        : maybeSource && { ...maybeSource, summary: priorRound ? sourceNotes(priorRound) : undefined };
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
      if (action.liveInput && !target.member.liveInput) throw Error('该成员当前不支持实时补充，请使用下一轮草稿。');
      if (action.evidence) {
        const c = view.groups?.find((g) => g.id === pair?.id)?.combination;
        const {runId, head} = action.evidence;
        const own = s.candidateId === runId && last?.id === runId && last.phase === 'pending' &&
          !!last.ended && !!last.canReview && !!last.head && last.head === head;
        const combined = c?.id === runId && !!c.head && c.head === head && c.canReview &&
          !c.stale && ['pending', 'failed'].includes(c.phase);
        if (!target.member.images || (!own && !combined))
          throw Error('截图与当前版本或接收成员不匹配，未派发。');
        checkFiles([{ name: 'review.png', bytes: action.evidence.bytes }], 'chat');
      }
      const files = action.files?.length
        ? [...(action.evidence ? [{ name: 'review.png', bytes: action.evidence.bytes }] : []), ...action.files]
        : undefined;
      if (files) checkFiles(files, 'chat');
      const opaque = files?.filter(f => !acceptsReference(target.member.id, f.name)) ?? [];
      if (opaque.length) {
        // A manual session needs the existing separate approval. Coordination
        // can only provide the one host-pinned output authorized for DSH.
        const allowed = binding ? action.allowResources===undefined && approvedCopy(binding,target.member.id,opaque)
          : action.allowResources===true;
        if (!allowed || target.member.engine !== 'native' ||
            opaque.some(f => !resourceOnly(target.member.id, f.name)))
          throw Error('当前成员不支持此类原件，不会转交其他成员解析。');
      } else if (action.allowResources !== undefined) throw stale();
      if (s.rounds.length >= 100 || Buffer.byteLength(JSON.stringify(row, null, 2)) > 6 * 1024 * 1024)
        throw Error('工作会话已满，请另建会话。');
      checkBudget(dir);
      const controller = binding?.controller ?? new AbortController();
      const round: WorkRound = {
        id: newRunId(),
        taskId: 'work',
        ...(action.liveInput ? { liveInput: true } : {}),
        ...(files?.length ? { referenceNames: files.map(f => f.name) } : {}),
        prompt: action.text.trim(),
        phase: 'confirming',
        message: '正在核对来源，等待确认',
        started: Date.now(),
        activity: [],
        files: [],
        checks: [],
      };
      if (this.jobs.has(round.id)) throw stale();
      const claim = this.projects.claimWork(dir, controller, pair ? { group: pair.id, id: s.id } : undefined);
      const before = { ...s };
      try {
        if (!last && s.title === '新工作会话') {
          // Keep quoted file contents out of navigation and notifications.
          s.title = sessionTitle(round.prompt);
        }
        s.updated = round.started;
        if (!binding) s.draft = '';
        s.rounds = [...s.rounds, round];
        binding?.round(round);
        book.save(row);
      } catch (error) {
        Object.assign(s, before);
        claim.release();
        throw error;
      }
      this.jobs.set(round.id, {
        key,
        dir,
        id: s.id,
        controller,
        session: s,
        group: pair?.id,
        role: pair ? (s.id === pair.ids[0] ? 'A' : 'B') : undefined,
      });
      this.notify(dir);
      const done = this.run(book, row, round, target, controller.signal, claim, pair, inherited, action.evidence, binding, files);
      if (binding) binding.done = done;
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
    pair?: StoredWork['group'],
    inherited?: NonNullable<ReturnType<typeof inheritedSource>> & { summary?: string },
    evidence?: { runId: string; head: string; bytes: Uint8Array },
    binding?: Binding,
    files?: Upload[],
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
        inherited,
        grouped: this.jobs.get(round.id)?.role,
        evidence,
        files,
        binding,
        validateGroup: (source) => {
          binding?.checkSource(source);
          const seed=binding?.autonomy;
          if(seed) {
            const src=book.entries.get(seed.owner);
            const latest=src?.session.rounds.at(-1);
            const origin=src?.session.rounds.find(r=>r.id===seed.runId);
            if(!src || source.runId!==seed.runId || source.head!==seed.head ||
              src.session.candidateId!==seed.runId || source.candidateKey!==src.candidateKey ||
              origin?.head!==seed.head || origin.phase!=='pending' || !origin.ended ||
              (seed.kind==='repair'||seed.kind==='continue' ? (src!==item || latest!==round) :
                (src===item || (latest!==origin && !(seed.kind==='handoff' && latest?.ended && latest.phase==='failed'))))) throw stale();
          }
          if (!s.candidateId && s.forkedFrom) {
            pinnedSource(book, s.forkedFrom, s.member.fingerprint);
            if (!source.candidateKey || book.entries.get(s.forkedFrom.sessionId)?.candidateKey !== source.candidateKey)
              throw stale();
          }
          if (!pair) return;
          const peer = book.entries.get(pair.ids.find((id) => id !== s.id)!);
          if (
            groupOwner(book)?.group !== pair ||
            !peer ||
            (peer.base && (source.base !== peer.base || source.ref !== peer.ref))
          )
            throw stale();
        },
        bindNative: (id) => {
          for (const other of book.entries.values())
            if (
              other !== item &&
              providerId(other.session.member.id) === providerId(s.member.id) &&
              other.checkout?.nativeId?.toLowerCase() === id.toLowerCase()
            )
              throw Error('原生会话与其他成员冲突，已停止。');
        },
        round,
        target,
        signal,
        save: () => book.save(item),
        notify,
        setGuide: guide => {
          const job = this.jobs.get(round.id);
          if (!job || job.session !== s) return;
          job.guide = guide;
          round.canSteer = !!guide && !signal.aborted;
          notify();
        },
        confirm: (detail, stop = signal) => this.confirm(dir, detail, stop),
      });
    } catch (error) {
      const reason = error instanceof Error ? redact(error.message).slice(0, 500) : '工作未完成。';
      const stopped = signal.aborted || reason.startsWith('已取消') || reason.startsWith('你已拒绝');
      round.phase = stopped ? 'stopped' : 'failed';
      round.message = signal.aborted ? '已停止本轮。此前的候选未被覆盖。' : reason;
      if (!s.draft && !round.activity.length) s.draft = round.prompt;
    } finally {
      // The request may be stopped while final usage is read. Do not expose
      // a terminal round until its progress entry and write claim can retire.
      delete round.canSteer;
      const finalPhase = round.phase;
      if (finalPhase === 'stopped') round.phase = 'stopping';
      try {
        const usage = await usageReport(dir);
        const reports = usage.records.filter((r) => r.runId === round.id);
        const totals = usageTotals(reports.map(r=>r.tokenUsage?.scope==='unknown'?{...r,tokens:undefined}:r));
        if (!usage.incomplete) {
          round.calls = totals.calls;
          round.tokens = totals.reported === totals.calls ? totals.tokens : undefined;
          if (s.member.engine === 'hub' && round.validation)
            round.validation.self=hubStageUsage(reports,round.tokens);
          // Never display a partial breakdown as the total for a round. Some
          // providers count cache reads separately, even above the input count.
          function detail(field: 'input'|'output'|'cacheRead') {
            if (!reports.length) return;
            let total=0;
            for(const r of reports){
              const n=r.tokenUsage?.[field];
              if (r.tokenUsage?.scope==='unknown'||n==null||n<0||!Number.isSafeInteger(n))return;
              total+=n;
            }
            if (Number.isSafeInteger(total)) return total;
          }
          round.inputTokens = detail('input');
          round.outputTokens = detail('output');
          round.cacheRead = detail('cacheRead');
          if (round.tokens!=null && reports.length && reports.every(r => r.tokenUsage?.cacheInInput === true &&
              r.tokenUsage.scope !== 'unknown' && r.tokenUsage.cacheRead != null &&
              r.tokenUsage.cacheRead <= (r.tokenUsage.input ?? -1) && r.tokenUsage.cacheRead <= r.tokens!)) {
            round.includedCacheRead = round.cacheRead;
          }
        }
      } catch {
        /* a missing meter cannot invalidate a candidate */
      }
      clearTimeout(timer);
      round.phase = finalPhase;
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
