import { describeConversation, type ConversationArchive } from './conversations.js';
import { isAgentId, agentMeta } from './types.js';
import { previewAssignments, availableAgentSet, groupPlanWaves, type RoutingSignals } from './routing.js';
import type {
  AssistanceHistory,
  AgentId,
  AgentStatus,
  ChatMessage,
  ExecuteResponse,
  HubConfig,
  HubEvent,
  HelpCard,
  LeadTurnResponse,
  LiveTaskRecord,
  MeetingEvent,
  PersistedWorkspace,
  PersistedLeadState,
  ConversationSummary,
  Plan,
  ProjectNotice,
  PermissionMode,
  WorkspaceAction,
  WorkspaceState,
  WorkspaceUpdate,
  RunResult,
} from './types.js';

// Review decisions also emit "finished", without completing a new turn.
export function hasNewReply({reason, completedActivity, state}: WorkspaceUpdate): boolean {
  if (reason !== 'finished' || !state.notice || state.notice === '已取消' || state.notice === '失败') return false;
  const last = state.messages.at(-1);
  if (completedActivity === 'thinking' || completedActivity === 'meeting') return last?.role === 'lead';
  return (completedActivity === 'running' || completedActivity === 'reviewing') &&
    last?.role === 'review' && !!state.runId && last.runId === state.runId;
}

export interface JobContext<E> {
  signal: AbortSignal;
  emit: (event: E) => void;
}

function message(role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: crypto.randomUUID(), role, content, timestamp: new Date().toISOString(), ...extra };
}

function decision(messages: ChatMessage[], id: string, planDecision: ChatMessage['planDecision']) {
  return messages.map((m) => (m.id === id ? { ...m, planDecision } : m));
}

// No live command may survive the job. Preserve the previous board reference
// when the user cancels preflight before starting a new run.
function withoutControls(tasks: LiveTaskRecord[]) {
  return tasks.some(t => t.control) ? tasks.map(({ control: _control, ...task }) => task) : tasks;
}

// Recovery is described by the host, never by persisted permissions or verification flags.
type CheckRecovery = (snapshot: PersistedWorkspace, card: HelpCard) => string | undefined;
function interruptedCards(snapshot: PersistedWorkspace, mode: PermissionMode, check?: CheckRecovery) {
  const cards = snapshot.requests;
  if (!Array.isArray(cards)) return;
  return cards.map((card): HelpCard => {
    const group = card.runId ? cards.filter((c) => c.runId === card.runId) : [card];
    const reason = card.direct && mode !== 'full' ? '请先在左下角重新开启完全访问权限。' : check?.(snapshot, card);
    return {
      ...card,
      stableId: card.stableId ?? card.id,
      phase: 'interrupted',
      info: undefined,
      verification: undefined,
      autoVerify: false,
      verified: false,
      recovery: {
        canResume: !reason,
        reason,
        scope: card.runId ? 'run' : 'request',
        taskIds: [...new Set(group.flatMap((c) => c.participants.flatMap((p) => (p.taskId ? [p.taskId] : []))))],
        requestIds: group.map((c) => c.id),
      },
    };
  });
}

const results: Record<AssistanceHistory['outcome'], string> = {
  answered: '已收到答复，继续执行',
  declined: '已停止此项',
  skipped: '已要求成员跳过推送',
  dismissed: '已放弃恢复，保留现有文件',
  cancelled: '等待已取消',
};

export function emptyWorkspace(path: string): WorkspaceState {
  return {
    path,
    revision: 0,
    conversationId: crypto.randomUUID(),
    permissionMode: 'auto',
    activity: 'idle',
    phase: '',
    messages: [],
    meetingEnabled: false,
    runId: null,
    runMode: null,
    runWarnings: [],
    liveTasks: [],
    totalCostUsd: 0,
  };
}

// Renderer refreshes can race an earlier openProject reply. Never put older data over newer events.
export function mergeWorkspace(all: Record<string, WorkspaceState>, next: WorkspaceState) {
  return (all[next.path]?.revision ?? -1) >= next.revision ? all : { ...all, [next.path]: next };
}

/** Owned by the main process. Renderer navigation never changes an in-flight job's destination. */
export class ProjectWorkspace {
  private current: WorkspaceState;
  private controller?: AbortController;
  private outputTimer?: ReturnType<typeof setTimeout>;

  constructor(
    path: string,
    saved: PersistedWorkspace | null,
    private readonly notify: (update: WorkspaceUpdate) => void,
    private readonly save: (data: PersistedWorkspace) => void,
    private readonly archive?: ConversationArchive,
    private readonly readLead?: () => PersistedLeadState | undefined,
    private readonly checkRecovery?: CheckRecovery,
  ) {
    const { lead, ...rest } = saved ?? {};
    this.current = {
      ...emptyWorkspace(path),
      ...rest,
      liveTasks: withoutControls(saved?.liveTasks ?? []),
      requests: saved ? interruptedCards(saved, saved.askBeforeRun ? 'ask' : 'auto', this.checkRecovery) : undefined,
      path,
      permissionMode: saved?.askBeforeRun === true ? 'ask' : 'auto',
      totalCostUsd: lead?.totalCostUsd ?? 0,
    };
  }

  get state() {
    return this.current;
  }
  setPermissionMode(mode: PermissionMode) {
    if (this.busy) throw new Error('请等待当前任务结束再切换权限。');
    if (this.current.permissionMode === mode) return;
    const requests = interruptedCards(this.current, mode, this.checkRecovery);
    if (mode === 'full') this.update({ permissionMode: mode, requests });
    else this.update({ permissionMode: mode, requests, askBeforeRun: mode === 'ask' }, true);
  }

  showRequest(card: HelpCard) {
    const requests = this.current.requests ?? [];
    const added = !requests.some((r) => r.id === card.id);
    const next = added ? [...requests, card] : requests.map((r) => (r.id === card.id ? card : r));
    this.update({ requests: next }, true, added ? 'assistance' : 'change');
  }

  closeRequest(id: string, decision: string, outcome: AssistanceHistory['outcome'] = 'answered') {
    this.closeRequests([id], decision, outcome);
  }

  closeRequests(ids: string[], decision: string, outcome: AssistanceHistory['outcome']) {
    const current = this.current;
    const cards = current.requests?.filter((c) => ids.includes(c.id));
    if (!cards?.length) return;
    const remaining = current.requests?.filter((c) => !ids.includes(c.id));
    const messages = cards.map((card) => {
      const assistance: AssistanceHistory = {
        requestId: card.id,
        stableId: card.stableId ?? card.id,
        kind: card.query.kind,
        participants: card.participants,
        question: card.query.question,
        decision,
        result: results[outcome],
        outcome,
        resolvedAt: Date.now(),
      };
      return message('system', '协助 · ' + assistance.question.slice(0, 90) + ' · ' + decision, { assistance });
    });
    const requests =
      outcome === 'dismissed'
        ? interruptedCards({ ...current, requests: remaining }, current.permissionMode, this.checkRecovery)
        : remaining;
    const dismissed = new Set(cards.flatMap((c) => c.participants.map((p) => p.taskId)));
    const liveTasks =
      outcome === 'dismissed'
        ? current.liveTasks.map((t) =>
            dismissed.has(t.task.id) ? { ...t, status: 'cancelled' as const, error: '已放弃恢复' } : t,
          )
        : current.liveTasks;
    this.update({ requests, liveTasks, messages: [...current.messages, ...messages] }, true);
  }

  get busy() {
    return !!this.controller;
  }

  private update(patch: Partial<WorkspaceState>, persist = false, reason: WorkspaceUpdate['reason'] = 'change') {
    clearTimeout(this.outputTimer);
    this.outputTimer = undefined;
    const previous = this.current.activity;
    const state = (this.current = { ...this.current, ...patch, revision: this.current.revision + 1 });
    if (persist) {
      try {
        this.save(this.snapshot());
        state.saveError = undefined;
      } catch (err) {
        state.saveError = '运行记录保存失败：' + (err as Error).message;
      }
    }
    this.notify({
      state,
      reason,
      ...(reason === 'finished' && previous !== 'idle' ? { completedActivity: previous } : {}),
    });
  }

  // An unsent first message already needs a stable conversation id. Persist
  // only the identity here, never the draft body in the searchable transcript.
  private retainedDraftId?:string;
  retainDraftConversation() {
    const {conversationId,messages,runId,conversationTitle}=this.current;
    if(this.retainedDraftId===conversationId || messages.length || runId || conversationTitle)return;
    this.save(this.snapshot());
    this.retainedDraftId=conversationId;
  }

  // An otherwise empty project may never have produced a persisted chat.
  // Keep its ID across restarts and archiving when a repair is confirmed.
  retainRepairConversation() {
    const snapshot = this.snapshot();
    if (!snapshot.messages.length && !snapshot.conversationTitle)
      snapshot.conversationTitle = '桌面验收修复';
    this.save(snapshot);
    if (snapshot.conversationTitle !== this.current.conversationTitle)
      this.update({ conversationTitle: snapshot.conversationTitle });
  }

  // A crash while the native artist is finishing must not lose an already
  // planned task. Keep the inert prompt on disk, out of the live chat, and
  // never store the separate, one-use approval.
  private imageCheckpoint?: ChatMessage;
  private snapshot(): PersistedWorkspace {
    const data = this.persisted(this.current, this.readLead?.() ?? { totalCostUsd: this.current.totalCostUsd });
    if (this.imageCheckpoint) data.messages = [...data.messages, this.imageCheckpoint];
    return data;
  }

  checkpointImage(message: ChatMessage) {
    const last = this.current.messages.at(-1);
    if (!this.controller || this.controller.signal.aborted || !message.pendingImage || this.imageCheckpoint ||
        !last || last.role !== 'user' || last.id !== message.pendingImage.userId ||
        message.pendingImage.conversationId !== this.current.conversationId ||
        last.demandId !== message.demandId || message.plan || message.planDecision)
      throw Error('原计划已失效。');
    this.save({...this.snapshot(), messages:[...this.current.messages,message]});
    this.imageCheckpoint = message;
  }

  // Store a usable plan as soon as the generated bytes are pinned. Meter
  // collection can still be pending. A restarted process must ask again.
  checkpointVerifiedImage(message: ChatMessage) {
    const previous = this.imageCheckpoint;
    const user = this.current.messages.at(-1);
    if (!this.controller || this.controller.signal.aborted || !previous?.pendingImage ||
        previous.pendingImage.conversationId !== this.current.conversationId ||
        user?.role !== 'user' || user.id !== previous.pendingImage.userId ||
        user.demandId !== previous.demandId || message.id !== previous.id ||
        message.role !== 'lead' || message.demandId !== previous.demandId ||
        message.imageJob?.agent !== previous.imageJob?.agent ||
        message.imageJob?.status !== 'generated' || message.imageJob.flow?.state !== 'ready' ||
        !message.artifact || message.artifact.id !== message.references?.[0]?.id ||
        !message.plan || message.planDecision !== 'pending' || message.pendingImage || message.coordinationId)
      throw Error('原计划已失效。');
    // Keep the verified asset for the in-memory error path too. Failure to
    // persist must interrupt the chain before any development dispatch.
    this.imageCheckpoint = message;
    this.save(this.snapshot());
  }

  restoreImagePlan(original: ChatMessage, restored: ChatMessage) {
    if (this.busy || !this.current.messages.includes(original) || !original.pendingImage || !restored.plan ||
        original.id !== restored.id || original.demandId !== restored.demandId || restored.coordinationId ||
        restored.planDecision !== 'pending') throw Error('原计划已失效。');
    const messages = this.current.messages.map(m=>m===original ? restored : m);
    this.save({...this.snapshot(), messages});
    this.update({messages, saveError:undefined, notice:'待确认'});
  }

  markHandoffIssue(messageId:string, reason:string) {
    const target = this.current.messages.find(m=>m.id===messageId);
    if (!target?.imageJob?.flow || target.coordinationId || target.planDecision !== 'pending') return;
    const messages = this.current.messages.map(m=>m===target ? {...m,imageJob:{...target.imageJob!,reason}} : m);
    this.update({messages, notice:'待确认'},true);
  }

  private persisted(state: WorkspaceState, lead?: PersistedLeadState): PersistedWorkspace {
    // The repair store owns interrupted repairs. They cannot resume via a
    // previous board run or inherit confirmation from a saved conversation.
    const requests = state.requests?.filter((card) => !card.repairId);
    const {
      conversationId,
      conversationTitle,
      messages,
      meetingEnabled,
      runId,
      runMode,
      runStartSha,
      runTitle,
      runWarnings,
      planReviews,
      liveTasks,
      delivery,
      lastReview,
      lastReviewer,
    } = state;
    return {
      ...(requests?.length ? { requests } : {}),
      ...(state.askBeforeRun === true ? { askBeforeRun: true } : {}),
      conversationId,
      conversationTitle,
      messages,
      meetingEnabled,
      runId,
      runMode,
      runStartSha,
      runTitle,
      runWarnings,
      planReviews,
      liveTasks: withoutControls(liveTasks),
      delivery,
      lastReview,
      lastReviewer,
      lead,
    };
  }

  async conversations(query: string): Promise<ConversationSummary[]> {
    const current = this.current;
    const rows: ConversationSummary[] = [];
    if (this.archive) {
      for await (const chat of this.archive.entries(current.conversationId)) {
        const row = describeConversation(chat, query);
        if (row) rows.push(row);
      }
    }
    rows.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    const active = describeConversation(current, query);
    if (active) rows.unshift(active);
    return rows;
  }

  assertConversation(id?: string) {
    if (id !== undefined && id !== this.current.conversationId) throw new Error('当前对话已改变，请重新操作。');
  }

  private switchConversation(id: string | undefined, hasDraft: boolean, restore: (state?: PersistedLeadState) => void) {
    const current = this.current;
    if (id === current.conversationId) return;
    if (!this.archive) throw new Error('无法访问对话历史。');
    const previous = this.snapshot();
    const keep =
      hasDraft ||
      previous.messages.length ||
      previous.runId ||
      previous.conversationTitle ||
      previous.lead?.sessionId ||
      previous.lead?.history?.length;
    if (!id && !keep) return;
    const { lead, ...saved } = id ? this.archive.read(id) : {};
    const next = {
      ...emptyWorkspace(current.path),
      ...saved,
      requests: 'requests' in saved ? interruptedCards(saved, current.permissionMode, this.checkRecovery) : undefined,
      permissionMode: current.permissionMode,
      askBeforeRun: current.askBeforeRun,
      path: current.path,
      revision: current.revision + 1,
      totalCostUsd: lead?.totalCostUsd ?? 0,
    };
    // Keep the current workspace and the live Lead intact if either disk write fails.
    if (keep) this.archive.write(previous);
    this.save(this.persisted(next, lead));
    restore(lead);
    this.current = next;
    this.notify({ state: next, reason: 'change' });
  }

  action(action: WorkspaceAction, restoreLead: (state?: PersistedLeadState) => void) {
    if (action.type === 'stop') {
      if (action.jobId === this.current.jobId) this.controller?.abort();
      return;
    }
    if (action.type === 'read') {
      if (action.revision === this.current.revision && this.current.notice) this.update({ notice: undefined });
      return;
    }
    if (action.type === 'toggle-meeting') {
      this.update({ meetingEnabled: !this.current.meetingEnabled }, true);
      return;
    }
    if (this.busy) throw new Error('请等待这个项目的当前任务结束。');
    if (action.type === 'adaptive') {
      this.pendingPlan(action.messageId);
      if (typeof action.enabled !== 'boolean') throw new Error('动态调整设置无效。');
      this.update(
        {
          messages: this.current.messages.map((m) =>
            m.id === action.messageId ? { ...m, adaptive: action.enabled } : m,
          ),
        },
        true,
      );
    } else if (action.type === 'assign') {
      const plan = this.pendingPlan(action.messageId);
      if (!plan.tasks.some((t) => t.id === action.taskId) || (action.agent !== undefined && !isAgentId(action.agent))) {
        throw new Error('请检查任务和负责人。');
      }
      const messages = this.current.messages.map((m) => {
        if (m.id !== action.messageId) return m;
        if (action.agent) return { ...m, overrides: { ...m.overrides, [action.taskId]: action.agent } };
        const overrides = { ...m.overrides };
        delete overrides[action.taskId];
        return { ...m, overrides };
      });
      this.update({ messages }, true);
    } else if (action.type === 'cancel-plan') {
      this.pendingPlan(action.messageId);
      this.update(
        { messages: decision(this.current.messages, action.messageId, 'cancelled'), notice: undefined },
        true,
      );
    } else if (action.type === 'reset' || action.type === 'switch-conversation') {
      this.assertConversation(action.from);
      if (action.type === 'switch-conversation') {
        if (!action.id) throw new Error('请选择对话。');
        this.switchConversation(action.id, !!action.hasDraft, restoreLead);
      } else this.switchConversation(undefined, false, restoreLead);
    } else if (action.type === 'rename-conversation') {
      this.assertConversation(action.from);
      const title = action.title.trim().replace(/\s+/g, ' ');
      if (!title || title.length > 80) throw new Error('对话标题应为 1 到 80 个字符。');
      this.save({ ...this.snapshot(), conversationTitle: title });
      this.update({ conversationTitle: title, saveError: undefined });
    }
  }

  // This transition is deliberately not a renderer WorkspaceAction. Save before
  // publishing the claim so a failed write can never authorize a worker.
  bindCoordination(messageId: string, id: string, repairTask?: string) {
    if (this.busy) throw Error('主对话正在工作。');
    const message = this.current.messages.find(m => m.id === messageId);
    if (!message?.plan) throw Error('原计划已失效。');
    if (repairTask !== undefined) {
      if (message.coordinationId !== id || message.repairDrafts?.includes(repairTask))
        throw Error('请检查计划和已有的修复草稿。');
    } else {
      this.pendingPlan(messageId);
      if (message.coordinationId) throw Error('该计划已委托。');
    }
    const messages = this.current.messages.map(m => m !== message ? m : {
      ...m, planDecision: 'executed' as const, coordinationId: id,
      ...(repairTask ? {repairDrafts: [...(m.repairDrafts ?? []), repairTask]} : {}),
    });
    this.save({...this.snapshot(), messages});
    this.update({messages, saveError: undefined});
  }

  pendingPlan(messageId: string) {
    const m = this.current.messages.find((m) => m.id === messageId);
    if (!m?.plan || m.coordinationId || (m.planDecision && m.planDecision !== 'pending'))
      throw new Error('这个计划无法执行，请检查项目与计划状态。');
    return m.plan;
  }

  private begin(activity: 'thinking' | 'running', patch: Partial<WorkspaceState>) {
    if (this.busy) throw new Error('这个项目已有任务在运行。');
    const jobId = crypto.randomUUID();
    const controller = (this.controller = new AbortController());
    this.update({ activity, jobId, jobStartedAt: Date.now(), notice: undefined, ...patch }, true);
    return controller;
  }

  private finish(notice: ProjectNotice | undefined, patch: Partial<WorkspaceState>) {
    this.controller = undefined;
    this.update(
      {
        ...patch,
        liveTasks: withoutControls(patch.liveTasks ?? this.current.liveTasks),
        activity: 'idle',
        phase: '',
        jobId: undefined,
        jobStartedAt: undefined,
        activeAgent: undefined,
        notice,
      },
      true,
      'finished',
    );
  }

  async chat(
    text: string,
    reviseId: string | undefined,
    call: (
      ctx: JobContext<MeetingEvent> & { meeting: boolean; onActivity: (label: string, creator?: AgentId) => void },
    ) => Promise<LeadTurnResponse>,
    extra?: Pick<ChatMessage, 'mediaMode' | 'files' | 'direct' | 'agent'>,
    agent?: AgentId,
    recovering = false,
    demand?: {id:string;skills:string[];route?:ChatMessage['leadRoute'];usage?:ChatMessage['planningUsage']},
  ) {
    if (reviseId) this.pendingPlan(reviseId);
    const meeting = !reviseId && !extra?.direct && this.current.meetingEnabled;
    const prev = reviseId ? decision(this.current.messages, reviseId, 'revised') : this.current.messages;
    const controller = this.begin('thinking', {
      requests: [],
      phase: extra?.direct ? '正在直接操作本机' : '',
      activeAgent: agent ?? this.readLead?.()?.activeAgent,
      messages: recovering ? prev : [...prev, message('user', text, {...extra, demandId:demand?.id})],
    });
    try {
      const turn = await call({
        signal: controller.signal,
        meeting,
        onActivity: (label, creator) => {
          if (controller !== this.controller || controller.signal.aborted) return;
          if (creator) this.update({ phase: label, activity: 'thinking', activeAgent: creator });
          else if (extra?.direct) {
            const phase = '直接执行 · ' + label;
            if (phase !== this.current.phase) this.update({ phase });
          }
        },
        emit: (e) => {
          if (this.controller === controller && !controller.signal.aborted) this.onMeeting(e);
        },
      });
      if (controller.signal.aborted) throw new Error('已取消');
      const messages = [...this.current.messages];
      if (turn.handoff)
        messages.push(
          message(
            'system',
            `负责人 ${turn.handoff.fromAgent} 暂不可用，已交接给 ${turn.handoff.toAgent}（已同步先前对话上下文）`,
          ),
        );
      const staged = this.imageCheckpoint;
      this.imageCheckpoint = undefined;
      messages.push(
        message('lead', turn.reply, {
          ...(staged && {id:staged.id}),
          ...(turn.pendingImage && {pendingImage:turn.pendingImage}),
          demandId:demand?.id, leadSkills:demand?.skills,
          leadRoute:demand?.route, planningUsage:demand?.usage,
          artifact: turn.artifact,
          ...(turn.imageJob && { imageJob: turn.imageJob }),
          ...(turn.references?.length && { references: turn.references }),
          plan: turn.plan ?? undefined,
          planErrors: turn.planErrors.length ? turn.planErrors : undefined,
          planDecision: turn.plan ? 'pending' : undefined,
          costUsd: turn.costUsd,
          agent: turn.agent,
          handoff: turn.handoff,
        }),
      );
      this.finish(turn.planErrors.length ? '需检查' : turn.plan ? '待确认' : '新回复', {
        messages,
        totalCostUsd: turn.totalCostUsd,
        meetingEnabled: turn.meeting ? false : this.current.meetingEnabled,
      });
    } catch (err) {
      const stopped = controller.signal.aborted || (err as Error)?.name === 'AssistanceDeclined';
      const messages = this.current.messages.filter((m) => !m.meetingLive);
      if (this.imageCheckpoint) {
        messages.push({...this.imageCheckpoint, planningUsage:demand?.usage});
        this.imageCheckpoint = undefined;
      }
      messages.push(message('system', stopped ? '已停止本次对话。' : (err as Error).message, { isError: !stopped, demandId:demand?.id, planningUsage:demand?.usage, leadRoute:demand?.route }));
      this.finish(stopped ? '已取消' : '失败', {
        messages: reviseId ? decision(messages, reviseId, 'pending') : messages,
      });
    }
  }

  private onMeeting(e: MeetingEvent) {
    if (e.type === 'meeting-start') {
      const meetingLive = {
        goal: e.goal,
        participants: e.participants,
        speaking: [],
        synthesizing: false,
        entries: [],
      };
      this.update({
        activity: 'meeting',
        messages: [...this.current.messages, message('meeting', '', { meetingLive })],
      });
      return;
    }
    const messages = this.current.messages.map((m) => {
      const live = m.meetingLive;
      if (!live) return m;
      if (e.type === 'meeting-done') return { ...m, meeting: e.result, meetingLive: undefined };
      const next = { ...live };
      if (e.type === 'meeting-speaker-start') next.speaking = [...new Set([...live.speaking, e.agent])];
      if (e.type === 'meeting-synthesizing') next.synthesizing = true;
      if (e.type === 'meeting-speaker-done') {
        next.speaking = live.speaking.filter((a) => a !== e.entry.agent);
        next.entries = [...live.entries.filter((a) => a.agent !== e.entry.agent), e.entry];
      }
      return { ...m, meetingLive: next };
    });
    this.update({ messages });
  }

  applyReview(run: RunResult) {
    const { delivery, runId } = run;
    if (!delivery) return;
    const current = this.current.runId === runId;
    const messages = this.current.messages.map((m) => (m.runId === runId && m.delivery ? { ...m, delivery } : m));
    const notice: ProjectNotice =
      delivery.outcome === 'discarded'
        ? '已丢弃'
        : delivery.outcome === 'reverted'
          ? '已回滚'
          : run.ok
            ? '已完成'
            : '部分完成';
    this.update(current ? { messages, delivery, notice } : { messages }, true, 'finished');
  }

  async execute(
    messageId: string,
    plan: Plan,
    config: HubConfig,
    statuses: AgentStatus[],
    call: (
      ctx: JobContext<HubEvent> & { signals: RoutingSignals; overrides: ChatMessage['overrides'] },
    ) => Promise<ExecuteResponse>,
    getRouting?: () => Promise<RoutingSignals>,
    usage?: {messageId:string; summarize:(runId:string)=>Promise<ChatMessage['planningUsage']>},
  ) {
    const overrides = this.current.messages.find((m) => m.id === messageId)?.overrides;
    const controller = this.begin('running', { phase: '检查工作区' });
    let started = false;
    const withUsage = async (messages:ChatMessage[]) => {
      const id = this.current.runId;
      if (!started || !usage || !id) return messages;
      const data = await usage.summarize(id).catch(()=>undefined);
      if (!data || this.controller!==controller || this.current.runId!==id) return messages;
      return messages.map(m=>m.id===usage.messageId && m.executionRunId===id ? {...m,planningUsage:data} : m);
    };
    try {
      const signals = getRouting ? await getRouting() : {};
      controller.signal.throwIfAborted();
      const waves = groupPlanWaves(plan);
      const res = await call({
        signals,
        overrides,
        signal: controller.signal,
        emit: (e) => {
          if (this.controller !== controller) return;
          if (e.type === 'run-start') {
            started = true;
            const limit = e.mode === 'in-place' ? 1 : config.concurrency;
            const preview = previewAssignments(waves, config, availableAgentSet(statuses), signals, overrides, limit);
            const tasks: LiveTaskRecord[] = waves.flatMap((wave, waveIndex) =>
              wave.map((task) => ({
                task,
                waveIndex,
                ...preview.get(task.id)!,
                status: 'queued' as const,
                output: '',
                filesChanged: [],
              })),
            );
            this.update(
              {
                requests: [],
                runId: e.runId,
                runMode: e.mode,
                runStartSha: e.startSha,
                runTitle: plan.summary || plan.goal,
                runWarnings: [],
                planReviews: e.planReviews ?? [],
                liveTasks: tasks,
                delivery: undefined,
                lastReview: undefined,
                lastReviewer: undefined,
                messages: decision(this.current.messages, messageId, 'running').map(m=>
                  m.id===usage?.messageId ? {...m,executionRunId:e.runId} : m),
              },
              true,
              'run-start',
            );
          } else if (e.type === 'plan-review') {
            const state = this.current;
            const planReviews = [...(state.planReviews ?? []), e.review];
            if (e.review.status !== 'applied') {
              this.update({ planReviews }, true);
              return;
            }
            const next = groupPlanWaves(e.plan);
            const preview = previewAssignments(next, config, availableAgentSet(statuses), signals, overrides);
            const previous = new Map(state.liveTasks.map((t) => [t.task.id, t]));
            const liveTasks = next.flatMap((wave, waveIndex) =>
              wave.map((task) => {
                const last = previous.get(task.id)!;
                return last.status === 'queued' ? { ...last, task, waveIndex, ...preview.get(task.id)! } : last;
              }),
            );
            const messages = state.messages.map((m) => (m.id === messageId ? { ...m, plan: e.plan } : m));
            messages.push(
              message(
                'system',
                `Lead 已在第 ${e.review.afterWave} 批后调整任务 ${e.review.changes.map((c) => c.taskId).join('、')}。${e.review.reason}`,
              ),
            );
            this.update({ planReviews, liveTasks, messages }, true);
          } else this.onRun(e);
        },
      });
      const messages = await withUsage(decision(this.current.messages, messageId, 'executed'));
      const { delivery, runId } = res.run;
      const completed = messages.find((m) => m.id === messageId);
      if (completed) {
        completed.assignments = Object.fromEntries(
          res.run.results.map((r) => [r.task.id, { agent: r.agent, reason: r.assignReason }]),
        );
      }
      if (delivery) messages.push(message('system', '验收报告', { runId, delivery }));
      const reviewer = res.reviewer ?? config.reviewer;
      if (res.review) messages.push(message('review', res.review, { runId, reviewer }));
      const notice =
        delivery?.outcome === 'pending'
          ? '待审阅'
          : delivery?.outcome === 'cancelled'
            ? '已取消'
            : delivery?.outcome === 'partial'
              ? '部分完成'
              : !res.run.ok
                ? '失败'
                : delivery?.verification.status === 'passed'
                  ? '已完成'
                  : '需检查';
      this.finish(notice, {
        messages,
        delivery,
        totalCostUsd: res.totalCostUsd,
        lastReview: res.review,
        lastReviewer: reviewer,
      });
    } catch (err) {
      const error = (err as Error).message;
      if (!started && error === '已返回计划，未运行任务。') {
        this.finish(undefined, {});
        return;
      }
      const stopped = controller.signal.aborted || (err as Error)?.name === 'AssistanceDeclined';
      if (!started && !stopped && !messageId) {
        this.finish(undefined, {});
        throw err;
      }
      const messages = await withUsage(decision(this.current.messages, messageId, started ? 'executed' : 'pending'));
      messages.push(message('system', stopped ? '已停止执行。' : '执行失败：' + error, { isError: !stopped }));
      const liveTasks = this.current.liveTasks.map((t) =>
        started && (t.status === 'queued' || t.status === 'running' || t.status === 'merging')
          ? { ...t, status: stopped ? ('cancelled' as const) : ('failed' as const), error }
          : t,
      );
      this.finish(stopped ? '已取消' : '失败', { messages, liveTasks });
    }
  }

  private onRun(e: Exclude<HubEvent, { type: 'run-start' | 'plan-review' }>) {
    const s = this.current;
    const task = (id: string, fn: (t: LiveTaskRecord) => LiveTaskRecord) =>
      s.liveTasks.map((t) => (t.task.id === id ? fn(t) : t));
    switch (e.type) {
      case 'progress':
        this.update({ phase: e.message, activeAgent: e.agent });
        break;
      case 'warn':
        this.update({ runWarnings: [...s.runWarnings, e.message] });
        break;
      case 'wave-start':
        this.update({ phase: `执行第 ${e.index + 1}/${e.total} 批任务` });
        break;
      case 'review-start':
        this.update({ activity: 'reviewing', activeAgent: e.agent, phase: '整理交付报告' });
        break;
      case 'task-step':
        this.update({
          liveTasks: task(e.taskId, (t) => ({
            ...t,
            lastOutputAt: e.step.time,
            steps: [...(t.steps ?? []), e.step].slice(-30),
          })),
        });
        break;
      case 'task-control':
        if (s.runId === e.control.runId && e.taskId === e.control.taskId)
          this.update({ liveTasks: task(e.taskId, (t) => ({ ...t, control: e.control })) });
        break;
      case 'task-start':
        this.update({
          liveTasks: task(e.taskId, (t) => ({
            ...t,
            agent: e.agent,
            reason: e.reason,
            workerId: e.workerId,
            status: 'running',
            startedAt: Date.now(),
          })),
        });
        break;
      case 'task-retry': {
        const { retry } = e;
        const action = retry.started ? '开始重试' : `${retry.reason}，${retry.delayMs / 1000} 秒后重试`;
        this.update(
          {
            liveTasks: task(e.taskId, (t) => ({
              ...t,
              retries: [...(t.retries ?? []).filter((r) => r.number !== retry.number), retry],
              output: (t.output + `\n${action}（${retry.number}/${retry.limit}）\n`).slice(-25000),
            })),
          },
          true,
        );
        break;
      }
      case 'task-output':
        // Coalesce output bursts before crossing the IPC bridge. Full output stays in the run log.
        this.current = {
          ...s,
          liveTasks: task(e.taskId, (t) => ({
            ...t,
            lastOutputAt: Date.now(),
            output: (t.output + e.chunk.slice(-25000)).slice(-25000),
          })),
        };
        this.outputTimer ??= setTimeout(() => this.update({}), 150);
        break;
      case 'task-handoff': {
        const { fromAgent, toAgent, reason, partialFiles } = e;
        const transfer = agentMeta(fromAgent).shortName + ' → ' + agentMeta(toAgent).shortName;
        const note = '任务 ' + e.taskId + ' 已交接 · ' + transfer;
        this.update(
          {
            messages: [...s.messages, message('system', note)],
            liveTasks: task(e.taskId, (t) => ({
              ...t,
              agent: toAgent,
              workerId: toAgent + ' · ' + e.taskId,
              reason: transfer + '（任务交接）',
              handoffHistory: [...(t.handoffHistory ?? []), { fromAgent, toAgent, reason, partialFiles }],
              output: (t.output + '\n' + note + '\n').slice(-25000),
            })),
          },
          true,
        );
        break;
      }
      case 'task-prepared':
        this.update({
          liveTasks: task(e.taskId, (t) => ({
            ...t,
            control: undefined,
            status: 'merging',
            durationMs: e.durationMs,
            filesChanged: e.filesChanged,
          })),
        });
        break;
      case 'task-done':
        this.update(
          { liveTasks: task(e.result.task.id, (t) => ({ ...t, ...e.result, control: undefined, reason: e.result.assignReason })) },
          true,
        );
        break;
      case 'merge':
        this.update({ liveTasks: task(e.taskId, (t) => ({ ...t, mergeOk: e.ok, mergeDetail: e.detail })) });
        break;
      case 'run-done':
        this.update(
          {
            activity: 'reviewing',
            phase: '正在整理总结',
            activeAgent: undefined,
            delivery: e.result.delivery,
            planReviews: e.result.planReviews,
            liveTasks: s.liveTasks.map((t) => ({ ...t, ...e.result.results.find((r) => r.task.id === t.task.id), control: undefined })),
          },
          true,
        );
        break;
    }
  }
}
