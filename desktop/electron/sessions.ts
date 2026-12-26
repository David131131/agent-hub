import { createHmac, randomBytes } from 'node:crypto';
import { ConsultationCenter } from './consultations.js';
import { applyUsageSettings } from '../../src/core/usage.js';
import { checkBudget, meteredAdapters, usageSettings, usageReport } from '../../src/core/usageStore.js';
import { TaskControls, type TaskCommand } from '../../src/core/taskControl.js';
import { AssistanceQueue, type HelpTools } from './assistance.js';
import { questionSchema, type HelpRecipient, type HelpResponse, type Interaction, type RecipientIdentity } from '../../src/core/assistance.js';
import { randomUUID as newDemand } from 'node:crypto';
import { decideRoute, localPlan, projectHints } from './leadRouting.js';
import { goalTotals } from './strategy.js';
import { tr } from '../src/i18n/index.js';
import type { ChatMessage } from '../src/shared/types.js';
import { targets } from './workSessions/worker.js';
import { demand, skillSettings } from '../../src/core/leadSkills/index.js';
import { leadRecipient } from '../../src/core/leadRecipient.js';
import { agentMeta, providerId, type AgentId, type ProviderId } from '../../src/core/registry.js';
import { pausedStatus, providerPaused, requireConnection } from '../../src/core/providerAccess.js';
import { availableAgents } from '../../src/core/router.js';
import { remainingQuota } from '../../src/core/quotaCache.js';
import { inMediaFolder } from '../../src/core/attachments.js';
import type { ExecuteOptions } from '../../src/core/executor.js';
import {
  PERMISSION_MODES,
  type ApprovalRequest,
  type PermissionMode,
  type WorkerPolicy,
} from '../../src/core/permissions.js';
import { canonicalPath } from '../../src/core/windowsPaths.js';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';
import { decideReview, type ReviewAction } from '../../src/core/review.js';
import { canSnapshot } from '../../src/core/snapshotRun.js';
import { resolve, sep } from 'node:path';
import {
  planWaves,
  createAdapters,
  expandHome,
  Hub,
  loadConfig,
  saveTeam,
  pickMode,
  RoutingPool,
  type Plan,
} from '../../src/core/index.js';
import { generateMedia, validateMedia } from '../../src/core/media.js';
import { inputKind, mediaAgent, provider, type MediaRequest } from '../../src/core/mediaTypes.js';
import type { WorkspaceAction, WorkspaceUpdate, PersistedWorkspace, HelpCard } from '../src/shared/types.js';
import { ProjectWorkspace } from '../src/shared/workspace.js';
import { CorruptWorkspaceError, conversationArchive, loadWorkspace, saveWorkspace, storeAsset, findAsset } from './workspaces.js';
import { failedRetry, interrupted, dismissInterrupted, reconcileInterrupted } from '../../src/core/recovery.js';

function reconcileDecisions(path: string, runId: string, saved: PersistedWorkspace) {
  const history = saved.messages.flatMap((message) => message.assistance ? [message.assistance] : []);
  reconcileInterrupted(runId, path, history);
}

function recoveryReason(path: string, saved: PersistedWorkspace, card: HelpCard) {
  if (!card.participants.length || !questionSchema.safeParse(card.query).success)
    return '协助记录不完整，无法安全恢复。';
  if (card.direct || card.planning) {
    const user = [...saved.messages].reverse().find((m) => m.role === 'user');
    if (!user?.content || !!user.direct !== !!card.direct) return '缺少原始任务。';
    if (user.files?.length) return '请重新附上资料后再提交。';
    return;
  }
  const jobs = card.runId && saved.runId === card.runId ? interrupted(card.runId, path)?.data.jobs : undefined;
  if (
    !jobs ||
    !card.participants.every((p) => {
      const job = p.taskId && jobs[p.taskId];
      return (
        job &&
        'waiting' in job &&
        !job.dismissed &&
        job.waiting.agent === p.agent &&
        job.waiting.query.kind === card.query.kind
      );
    })
  )
    return '当前运行没有可安全恢复的检查点，请检查保留的文件。';
}

interface Session {
  identity: string;
  assistance: AssistanceQueue;
  controls?: TaskControls;
  workspace: ProjectWorkspace;
  hub?: Hub;
  error?: string;
  opening?: Promise<void>;
  detection?: symbol;
  connectionsChanged?: boolean;
  root: string;
}

function pathFor(dir: string) {
  return resolve(expandHome(dir));
}
function overlaps(a: string, b: string) {
  return a === b || a === sep || b === sep || a.startsWith(b + sep) || b.startsWith(a + sep);
}

export type Preflight = (
  hub: Hub,
  signal: AbortSignal,
  resumeId?: string,
  retryPlan?: Plan,
  reviewLimit?: number,
  parallel?: boolean,
  pausedMode?: 'worktree' | 'snapshot' | 'in-place',
) => Promise<'worktree' | 'snapshot' | 'in-place'>;

export type PermissionDialog = (
  project: string,
  request: ApprovalRequest | { kind: 'full' },
  signal?: AbortSignal,
) => Promise<boolean>;

export class ProjectSessions {
  private readonly confirmationKey = randomBytes(32);
  private readonly routing = new RoutingPool();
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, number>();
  private readonly archiving = new Map<string, Promise<void>>();

  // A run can appear on the board before its final summary has completed.
  // Wait only for its own snapshot so a reference cannot change between
  // the first listing and the user's first click.
  async waitForArchive(runId: string) {
    await this.archiving.get(runId);
  }

  private readonly singleWorkers = new Map<string, {
    dir:string; group?:string; controllers: Map<string,AbortController>;
  }>();
  coordinating: (dir:string) => boolean = () => false;
  coordinationContext(dir:string,cid:string) {
    const {workspace,identity}=this.get(dir);
    workspace.assertConversation(cid);
    return {workspace,identity};
  }
  hasWorkSession(dir:string) {
    const entry = this.sessions.get(pathFor(dir));
    return !!entry && this.singleWorkers.has(entry.root);
  }

  // Hold the existing write exclusion through approval, assistance, verification
  // and durable candidate creation, while keeping independent consultations open.
  claimWork(dir:string, controller:AbortController, pair?:{group:string; id:string}) {
    const {root,workspace}=this.get(dir);
    const existing=this.singleWorkers.get(root);
    const id=pair?.id ?? '';
    if (!existing) this.forJob(dir, true);
    else if (!pair || existing.group!==pair.group || existing.dir!==dir || existing.controllers.has(id) ||
      existing.controllers.size>=2 || this.previewRoot(dir)!==root || workspace.busy)
      throw Error('该目录有成员正在工作，请等待完成或先停止。');
    // Joining only a validated pair keeps the original adapter set frozen.
    const lock=existing ?? {dir, group:pair?.group, controllers:new Map<string,AbortController>()};
    lock.controllers.set(id,controller);
    this.singleWorkers.set(root,lock);
    return {conversationId:workspace.state.conversationId, release:()=>{
      if (this.singleWorkers.get(root)!==lock || lock.controllers.get(id)!==controller) return;
      lock.controllers.delete(id);
      if(!lock.controllers.size)this.singleWorkers.delete(root);
    }};
  }

  private readonly deciding = new Set<string>();
  private readonly removing = new Set<string>();
  readonly consultations = new ConsultationCenter(dir => {
    const {identity, root, hub} = this.get(dir);
    if (this.previewRoot(dir) !== root ||
        [...this.removing, ...this.deciding].some(p => overlaps(p, root)))
      throw Error('项目正在移除或审阅，请稍后再试。');
    return { key:identity, statuses:hub?.statuses ?? [] };
  });

  hasConsultation(dir:string) {
    const session = this.sessions.get(pathFor(dir));
    return !!session && this.consultations.has(session.identity);
  }

  leadDraft(dir:string,cid:string,value?:string) {
    const {workspace}=this.get(dir);
    // Navigation can overtake the initial read. Never return a different draft.
    if(value===undefined && workspace.state.conversationId!==cid)return '';
    workspace.assertConversation(cid);
    if(value)workspace.retainDraftConversation();
    return this.consultations.leadDraft(dir,cid,value);
  }

  constructor(
    private readonly notify: (update: WorkspaceUpdate) => void,
    private readonly openHub: (path: string) => Promise<Hub> = (dir) => Hub.open(dir),
    private readonly confirm: PermissionDialog = async () => false,
    private readonly helpTools?: HelpTools,
    private readonly saveArtifacts?: (dir:string, runId:string, conversationId?:string)=>Promise<void>,
    private readonly verifyPage?: (project: string) => ExecuteOptions['browserChecks'],
  ) {}

  // WorkspaceIndex passes an already resolved project path. Avoid rebuilding
  // the array of open workspaces for each archived conversation in search.
  searchLead(path:string,cid:string){
    const state=this.sessions.get(path)?.workspace.state;
    return state?.conversationId===cid?state:undefined;
  }

  get states() {
    return [...this.sessions.values()].map((s) => s.workspace.state);
  }
  get applyingReview() {
    return this.deciding.size > 0;
  }

  get busy() {
    return this.singleWorkers.size>0 || this.consultations.busy || [...this.sessions.values()].some((s) => s.workspace.busy || this.coordinating(s.workspace.state.path));
  }

  stopAll() {
    for(const lock of this.singleWorkers.values())for(const controller of lock.controllers.values())controller.abort();
    this.consultations.stopAll();
    for (const { workspace } of this.sessions.values()) {
      if (workspace.state.jobId) workspace.action({ type: 'stop', jobId: workspace.state.jobId }, () => {});
    }
  }

  assertFree(dir: string, delegated = false) {
    const path = pathFor(dir);
    let root: string;
    try {
      root = canonicalPath(path);
    } catch {
      root = path;
    }
    if ([...this.removing].some((p) => overlaps(p, root))) throw new Error('正在移除这个项目。');
    if ([...this.deciding].some((p) => overlaps(p, root))) throw new Error('正在处理交付或清理存储，请稍候。');
    if ([...this.singleWorkers.keys()].some(p=>overlaps(p, root) || overlaps(p,path))) throw Error('该目录有成员正在工作，请等待完成或先停止。');
    for (const s of this.sessions.values()) {
      // The project stays reserved between dependent workers, during setup and before combination.
      const claimed = this.coordinating(s.workspace.state.path) && !(delegated && path === s.workspace.state.path);
      if ((s.workspace.busy || claimed) && (overlaps(root, s.root) || overlaps(path, s.workspace.state.path))) {
        throw new Error('这个目录或关联目录已有任务运行，请等待完成或先停止。');
      }
    }
    return root;
  }

  async withIdleProject<T>(dir: string, action: () => Promise<T>) {
    if (this.hasConsultation(dir)) throw Error('请先等待成员咨询结束或停止咨询。');
    const root = this.assertFree(dir);
    this.deciding.add(root);
    try {
      return await action();
    } finally {
      this.deciding.delete(root);
    }
  }

  async decide(dir: string, runId: string, head: string, action: ReviewAction) {
    return this.withIdleProject(dir, async () => {
      if (action === 'accept') await this.saveArtifacts?.(dir, runId);
      const run = await decideReview(dir, runId, head, action);
      const session = this.sessions.get(dir);
      if (session?.workspace.state.runId === runId) session.hub?.lead.rememberDelivery(run);
      session?.workspace.applyReview(run);
      return run.delivery!;
    });
  }

  async remove<T>(dir: string, remove: () => Promise<T>) {
    if (this.hasConsultation(dir)) throw Error('请先停止该项目的成员咨询。');
    const root = this.assertFree(dir);
    this.removing.add(root);
    try {
      const result = await remove();
      const path = pathFor(dir);
      const removed = this.sessions.get(path);
      if (removed) {
        this.revisions.set(path, removed.workspace.state.revision + 1);
        this.consultations.forget(removed.identity);
      }
      this.sessions.delete(path);
      return result;
    } finally {
      this.removing.delete(root);
    }
  }

  async open(dir: string) {
    const path = pathFor(dir);
    const root = canonicalPath(path);
    if ([...this.removing].some((p) => overlaps(p, root))) throw new Error('正在移除这个项目。');
    let session = this.sessions.get(path);
    const identity = projectKey(path);
    if (session && session.identity !== identity) {
      this.assertFree(dir);
      this.revisions.set(path, session.workspace.state.revision + 1);
      this.sessions.delete(path);
      session = undefined;
    }
    let saved: PersistedWorkspace | null = null;
    if (!session?.workspace.busy && !session?.opening && !this.hasWorkSession(path)) {
      try {
        saved = loadWorkspace(path);
      } catch (error) {
        if (session && error instanceof CorruptWorkspaceError) {
          this.revisions.set(path, session.workspace.state.revision + 1);
          this.sessions.delete(path);
        }
        throw error;
      }
    }
    if (!session) {
      if (saved?.runId) reconcileDecisions(path, saved.runId, saved);
      const workspace = new ProjectWorkspace(
        path,
        saved,
        this.notify,
        (data) => {
          assertProject(path, identity);
          saveWorkspace(path, data);
        },
        conversationArchive(path),
        () => this.sessions.get(path)?.hub?.serializeLead() ?? loadWorkspace(path)?.lead,
        (snapshot, card) => recoveryReason(path, snapshot, card),
      );
      // The renderer merges snapshots by path and revision. A new folder must
      // supersede any prior snapshot cached under the same path.
      workspace.state.revision = this.revisions.get(path) ?? 0;
      session = { workspace, root, identity, assistance: new AssistanceQueue(workspace, this.helpTools) };
      this.sessions.set(path, session);
    }
    const entry = session;
    if (!entry.hub && !entry.opening) {
      entry.opening = this.openHub(path)
        .then((hub) => {
          assertProject(path, identity);
          if (saved?.lead) hub.restoreLead(saved.lead);
          entry.hub = hub;
          entry.error = undefined;
        })
        .catch((err) => {
          entry.error = (err as Error).message;
        })
        .finally(() => {
          entry.opening = undefined;
        });
    }
    await entry.opening;
    if (this.sessions.get(path) !== entry) throw new Error('项目已移除。');
    assertProject(path, identity);
    return entry;
  }

  private refresh(hub: Hub) {
    // Re-read the project's rules after other jobs may have changed them.
    hub.updateRuntime(loadConfig(hub.cwd));
  }

  private get(dir: string) {
    const session = this.sessions.get(pathFor(dir));
    if (!session) throw new Error('请先打开项目。');
    assertProject(session.workspace.state.path, session.identity);
    return session;
  }

  previewRoot(dir: string) {
    const session = this.get(dir);
    if (session.root !== canonicalPath(pathFor(dir))) throw new Error('项目的实际路径已改变，请重新打开项目。');
    return session.root;
  }

  // A repair uses the same metered native adapters as a normal project job.
  // It owns its own cancellation signal and must never post help to a later chat.
  repairContext(dir: string, conversationId: string) {
    const { hub, workspace, assistance } = this.get(dir);
    workspace.assertConversation(conversationId);
    if (!hub) throw Error('请先在项目团队中连接可执行任务的成员。');
    const { mode, approve } = this.policy(workspace);
    const ask = (id: string, request: Interaction, signal: AbortSignal) => {
      if (this.get(dir).workspace !== workspace) throw Error('请重新打开原项目后核对修复记录。');
      workspace.assertConversation(conversationId);
      return assistance.askRepair(id, request, signal);
    };
    return { hub, mode, approve, ask, retain: () => workspace.retainRepairConversation() };
  }

  private forJob(dir: string, delegated = false) {
    const session = this.get(dir);
    const { hub, workspace } = session;
    if (!hub) throw new Error(session.error || '请确认 Lead 已就绪。');
    const root = this.assertFree(dir, delegated);
    if (root !== session.root) throw new Error('项目的实际路径已改变，请重新打开应用。');
    // Freeze the running session, including its reviewer and adapters, until its job settles.
    this.refresh(hub);
    return { hub, workspace };
  }

  async setPermissionMode(dir: string, mode: PermissionMode) {
    const session = this.get(dir);
    if (!PERMISSION_MODES.includes(mode)) throw new Error('无效的权限设置。');
    const check = () => {
      if (this.get(dir) !== session || this.assertFree(dir) !== session.root)
        throw new Error('项目已改变，请重新打开后操作。');
    };
    check();
    const before = session.workspace.state;
    if (before.permissionMode === mode) return;
    if (mode === 'full') {
      if (!(await this.confirm(session.root, { kind: 'full' }))) return;
      check();
      if (before !== session.workspace.state) throw new Error('项目状态已改变，请重新确认权限。');
    }
    session.workspace.setPermissionMode(mode);
  }

  private policy(workspace: ProjectWorkspace): WorkerPolicy {
    const { permissionMode: mode, path } = workspace.state;
    const assist = this.get(path).assistance.ask;
    if (mode !== 'ask') return { mode, assist, approve: (request, signal) => this.confirm(path, request, signal) };
    return { mode, assist, approve: (request, signal) => this.confirm(path, request, signal) };
  }

  // Use the existing metered adapter and a fresh, read-only, single-image turn.
  // Never let a change of recipient or execution mode silently redirect a screenshot.
  private imageRecipient(dir: string) {
    const { hub } = this.get(dir);
    if (!hub) throw Error('请先连接支持图片的成员。');
    const config = applyUsageSettings(loadConfig(dir), usageSettings(dir), availableAgents(hub.statuses));
    const remaining = remainingQuota(config);
    const ready = availableAgents(hub.statuses);
    const id = [config.reviewer, config.lead, ...config.enabledAgents].find(a =>
      ready.has(a) && config.enabledAgents.includes(a) && remaining[a] !== 0 &&
      agentMeta(a).supportsImages && hub.adapters[a]?.id === a);
    if (!id || config.workMode === 'local-only') throw Error('当前团队或执行模式没有可用的视觉成员。');
    const target = leadRecipient(config, id).recipient;
    if (target.fingerprint !== leadRecipient(hub.config, id).recipient.fingerprint) throw Error('接收成员已变更，请重新打开项目。');
    checkBudget(dir);
    return { id, target, adapter: hub.adapters[id]!, label: agentMeta(id).name + ' · ' + (target.model || '默认模型') };
  }

  async inspectScreenshot(dir: string, image: Uint8Array, prompt: string, signal: AbortSignal,
      approve: (recipient: string) => Promise<boolean>) {
    const before = this.imageRecipient(dir);
    if (!(await approve(before.label))) throw Error('未授权发送截图。');
    signal.throwIfAborted();
    return this.withIdleProject(dir, () => inMediaFolder([{ name: 'preview.png', bytes: image }], async (cwd, images) => {
      const after = this.imageRecipient(dir);
      if (after.id !== before.id || after.target.fingerprint !== before.target.fingerprint || after.adapter !== before.adapter)
        throw Error('接收成员已变更，请重新确认。');
      signal.throwIfAborted();
      const result = await after.adapter.run(prompt, {
        cwd, images, mode: 'readonly', isolatedMedia: true, timeoutMs: 60000, signal, usageTag: { kind: 'review' },
      });
      if (!result.ok) throw Error('未能完成截图复核。');
      return result.text;
    }));
  }

  private planningTarget(dir: string, cid: string, id: string) {
    const { workspace, identity, hub } = this.get(dir);
    workspace.assertConversation(cid);
    this.assertFree(dir);
    const card = workspace.state.requests?.find((r) => r.id === id);
    const original = card?.participants[0]?.agent;
    if (!card?.planning || card.phase !== 'interrupted' || !original)
      throw new Error('这个规划请求已失效。');
    if (hub) this.refresh(hub);
    const ready = hub?.lead.readyAgent();
    const candidate = ready && hub?.adapters[ready]?.id === ready ? ready : undefined;
    const target = hub && candidate ? leadRecipient(hub.config, candidate) : undefined;
    const requiresConfirmation = !!target &&
      (candidate !== original || card.recipient?.fingerprint !== target.recipient.fingerprint);
    // Bind approval to this process, project, conversation, question and effective
    // destination. Do not persist or let the renderer choose a replacement member.
    const confirmation = requiresConfirmation && target
      ? createHmac('sha256', this.confirmationKey)
          .update(JSON.stringify([identity, cid, id, original, target.recipient.fingerprint]))
          .digest('hex')
      : undefined;
    const preview: HelpRecipient = {
      original, originalModel: card.recipient?.model, candidate, candidateModel: target?.recipient.model,
      candidateService: target?.service, requiresConfirmation, confirmation,
    };
    return { preview, recipient: target?.recipient };
  }

  helpRecipient(dir: string, cid: string, id: string): HelpRecipient {
    return this.planningTarget(dir, cid, id).preview;
  }

  private checkRecipient(dir: string, agent: AgentId, recipient?: RecipientIdentity) {
    const { hub } = this.get(dir);
    const config = applyUsageSettings(loadConfig(dir), usageSettings(dir));
    if (
      !recipient ||
      hub?.adapters[agent]?.id !== agent ||
      !hub.statuses.some((s) => s.id === agent && s.installed && s.auth !== 'missing') ||
      !config.enabledAgents.includes(agent) ||
      leadRecipient(config, agent).recipient.fingerprint !== recipient.fingerprint
    )
      throw new Error('协助接收方或模型已改变，未发送回答。请重新确认项目团队和连接。');
  }

  respond(dir: string, cid: string, response: HelpResponse, preflight: Preflight, confirmation?: string) {
    const { workspace, assistance } = this.get(dir);
    workspace.assertConversation(cid);
    this.previewRoot(dir);
    const card = workspace.state.requests?.find((r) => r.id === response.id);
    if (!card) throw new Error('这个请求已失效。');
    if (response.action === 'answer' || response.action === 'resume') checkBudget(dir, card.participants.length);
    if (card.phase !== 'interrupted') {
      if (card.planning && response.action === 'answer')
        this.checkRecipient(dir, card.participants[0].agent, card.recipient);
      return assistance.respond(response);
    }
    this.assertFree(dir);
    if (response.action === 'dismiss' || response.action === 'dismissAll') {
      const selected =
        response.action === 'dismissAll' && card.runId
          ? (workspace.state.requests ?? []).filter((c) => c.phase === 'interrupted' && c.runId === card.runId)
          : [card];
      if (card.runId && card.runId === workspace.state.runId) {
        const ids = selected.flatMap((c) => c.participants.flatMap((p) => (p.taskId ? [p.taskId] : [])));
        dismissInterrupted(card.runId, dir, ids);
      }
      workspace.closeRequests(
        selected.map((c) => c.id),
        '已放弃恢复',
        'dismissed',
      );
      return Promise.resolve();
    }
    if (response.action !== 'resume') throw new Error('请先恢复任务。');
    const reason = recoveryReason(dir, workspace.state, card);
    if (reason) throw new Error(reason);
    if (card.planning) {
      const { preview, recipient } = this.planningTarget(dir, cid, card.id);
      if (!preview.candidate || !recipient) throw new Error('暂无可接收此问题的负责人，请稍后再试。');
      if (confirmation !== preview.confirmation) throw new Error('接收方或模型已改变，请先确认是否转交。');
      const original = [...workspace.state.messages].reverse().find((m) => m.role === 'user');
      if (!original || original.files?.length || !card.participants[0]) throw new Error('请重新附上资料后再提交。');
      return this.chat(dir, original.content, undefined, cid, undefined, {
        ...card.participants[0],
        agent: preview.candidate,
        recipient,
        stableId: card.stableId ?? card.id,
        query: questionSchema.parse(card.query),
      });
    }
    if (card.direct) {
      const original = [...workspace.state.messages].reverse().find((m) => m.direct && m.role === 'user');
      if (!original || !card.participants[0]) throw new Error('缺少原始任务。');
      return this.direct(dir, original.content, cid, {
        ...card.participants[0],
        stableId: card.stableId ?? card.id,
        query: questionSchema.parse(card.query),
      });
    }
    return this.execute(dir, '', card.runId, preflight);
  }

  direct(dir: string, message: string, conversationId: string, restored?: Interaction) {
    const { workspace, hub } = this.forJob(dir);
    workspace.assertConversation(conversationId);
    if (!conversationId || !message.trim() || workspace.state.permissionMode !== 'full')
      throw new Error('请确认当前项目具有完全访问权限，并输入要执行的操作。');
    checkBudget(dir);
    return workspace.chat(
      message,
      undefined,
      ({ signal, onActivity }) => hub.lead.direct(message, signal, onActivity, this.get(dir).assistance.ask, restored),
      { direct: true },
      hub.lead.activeAgent,
      !!restored,
    );
  }

  async getRouting(dir: string) {
    const { workspace } = this.get(dir);
    const cwd = workspace.state.path;
    const [signals, mode] = await Promise.all([
      this.routing.snapshot(cwd, loadConfig(cwd)),
      pickMode(cwd, 'auto', () => {}),
    ]);
    signals.isolation = mode;
    if (mode === 'in-place') {
      signals.snapshotAvailable = await canSnapshot(cwd);
      if (!signals.snapshotAvailable) signals.slotLimit = 1;
    }
    return signals;
  }

  action(dir: string, action: WorkspaceAction) {
    // A moved or removed directory must never prevent stopping its existing job.
    if (action.type === 'stop') {
      this.sessions.get(pathFor(dir))?.workspace.action(action, () => {});
      return;
    }
    const { workspace, hub } = this.get(dir);
    if ((this.hasWorkSession(dir) || this.coordinating(dir)) && action.type !== 'read') throw Error('请先等待当前成员工作完成或停止后再切换主对话。');
    if (this.deciding.has(this.get(dir).root) && action.type !== 'read') throw new Error('正在处理交付或清理存储，请稍候。');
    workspace.action(action, (lead) => {
      hub?.lead.reset();
      if (lead) hub?.restoreLead(lead);
    });
  }

  conversations(dir: string, query: string) {
    return this.get(dir).workspace.conversations(query);
  }

  asset(dir: string, conversationId: string, id: string) {
    const { workspace } = this.get(dir);
    workspace.assertConversation(conversationId);
    return findAsset(workspace.state, id);
  }

  chat(
    dir: string,
    text: string,
    reviseId?: string,
    conversationId?: string,
    media?: MediaRequest,
    restored?: Interaction,
  ) {
    if (this.coordinating(dir)) throw Error('Lead 正在协调工作，可查看进度或先停止委托。');
    const session = this.get(dir);
    const { workspace } = session;
    workspace.assertConversation(conversationId);
    if (media) {
      if (!conversationId || reviseId) throw new Error('请在当前对话中发送附件或创作请求。');
      validateMedia(text, media);
      if (this.assertFree(dir) !== session.root) throw new Error('项目路径已改变。');
    }
    const creation = media && media.mode !== 'chat';
    if (creation && usageSettings(dir).mode === 'local-only')
      throw new Error('仅本地模式不调用媒体创作服务。');
    const creator = creation ? mediaAgent(media.mode, media.agent, loadConfig(dir).enabledAgents) : undefined;
    if (creator) requireConnection(creator);
    if (creation && !provider(media.mode) && !creator) throw new Error('请先在团队中启用相应的创作成员。');
    const hub = creation ? session.hub : this.forJob(dir).hub;
    if (!creation || creator) checkBudget(dir);
    const files = media?.files.map((f) => storeAsset(workspace.state, f.bytes, f.name, inputKind(f.name)));
    const log = workspace.state.messages;
    const prior = log.at(-1);
    const previousUser = [...log].reverse().find(m => m.role === 'user');
    const retry = !media && previousUser?.content === text && previousUser.demandId === prior?.demandId &&
      (prior?.isError || prior?.planErrors?.length);
    // A local proposal is not a model turn. Sending the same request for a
    // deeper plan supersedes it without creating a duplicate open delegation.
    if (!media && !restored && !reviseId && previousUser?.content===text && previousUser.demandId &&
        previousUser.demandId===prior?.demandId && (retry || usageSettings(dir).leadMode==='deep')) {
      const pending=log.find(m=>m.demandId===previousUser.demandId && m.leadRoute?.level==='local' &&
        m.planDecision==='pending' && !m.coordinationId);
      if(pending)reviseId=pending.id;
    }
    const id = reviseId ? log.find(m=>m.id===reviseId)?.demandId :
      restored || retry ? previousUser?.demandId : undefined;
    const scope: {id:string;skills:import('../../src/core/leadSkills/index.js').LeadSkill[];
      route?:ChatMessage['leadRoute']; lightIndex?:string; usage?:ChatMessage['planningUsage']} = { id:id && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ? id : newDemand(), skills:[] };
    return workspace.chat(
      text,
      reviseId,
      async ({ signal, meeting, emit }) => {
        if (creation) {
          if (hub) this.refresh(hub);
          const policy = this.policy(workspace);
          if (creator && policy.mode === 'ask') {
            const allowed = await policy.approve(
              {
                kind: 'worker',
                agent: creator,
                title: '在独立临时目录创作媒体',
                detail: text,
                cwd: '临时目录',
              },
              signal,
            );
            signal.throwIfAborted();
            if (!allowed) throw new Error('已取消创作，未启动 Agent。');
          }
          const output = await generateMedia(
            text,
            { ...media, agent: creator },
            hub?.adapters ?? meteredAdapters(dir, createAdapters(loadConfig(dir))),
            signal,
          );
          signal.throwIfAborted();
          const name = `agent-hub-${Date.now()}.${output.ext}`;
          const artifact = storeAsset(workspace.state, output.bytes, name, output.kind, output.source);
          return {
            artifact,
            reply: `已生成 ${name}`,
            plan: null,
            planErrors: [],
            totalCostUsd: workspace.state.totalCostUsd,
          };
        }
        if (!hub) throw new Error('Lead 尚未就绪。');
        if(!media && !reviseId && !restored && !meeting && hub.config.workMode!=='quality' &&
           hub.config.workMode!=='local-first' && hub.config.workMode!=='local-only' &&
           !previousUser && !hub.lead.history.length && !hub.lead.sessionId) {
          const mode=usageSettings(dir).leadMode??'smart';
          const quota=remainingQuota(hub.config);
          const enabled=hub.config.enabledAgents;
          const workers=targets(this,dir,workspace.state.conversationId).flatMap(({member})=>
            member.engine==='native' && !member.blocked && quota[providerId(member.id)]!==0?[member.id]:[]);
          const hints=projectHints(dir,session.identity);
          const route=decideRoute({text,mode,workers,enabled,preferred:hub.config.lead,first:true,
            hasReadme:hints.hasReadme});
          let useRouting=false;
          try {
            const prefs=skillSettings();
            useRouting=!prefs.disabled.includes('strategy') && !prefs.preference.trim();
          } catch { /* Invalid settings cannot opt a user into local routing. */ }
          if(useRouting && route.level==='local') {
            scope.route={level:'local',reason:route.reason,member:route.member};
            // No CLI, native ID or worker permission is created here.
            const reply=tr("已在本机整理需求，等待你确认。");
            const plan=localPlan(route);
            return {reply,plan,planErrors:[],totalCostUsd:hub.lead.totalCostUsd};
          }
          if(useRouting&&route.level==='light'&&hints)scope.lightIndex=hints.summary;
          scope.route={level:scope.lightIndex!==undefined?'light':'deep',reason:route.reason};
        }
        // Keep a local user's original request for follow-up questions, without
        // inventing an assistant message or resending the request on a retry.
        if(!hub.lead.history.length && !hub.lead.sessionId && previousUser && text!==previousUser.content &&
           log.some(m=>m.leadRoute?.level==='local' && m.demandId===previousUser.demandId)) {
          hub.lead.history.push({role:'user',text:previousUser.content});
        }
        const collect=async()=>{
          scope.route??={level:'deep',reason:'complex'};
          try {
            const report=await usageReport(dir,'month');
            const usage=goalTotals(report.records,'',scope.id,report.incomplete);
            if(usage.calls)scope.usage=usage;
          } catch { /* Do not mask a provider error with a reporting error. */ }
        };
        const { turn, meeting: result } = await demand.run(scope,()=>hub.chatWithMeeting(text, {
          assist: async (request, controller) => {
            const reply = await session.assistance.ask(request, controller);
            // Acceptance and verification can be asynchronous. Revalidate after
            // waiting as well as when the renderer first submits the answer.
            this.checkRecipient(dir, request.agent, request.recipient);
            return reply;
          },
          restored,
          files: media?.files,
          signal,
          meeting: !reviseId && !restored && (hub.config.workMode === 'quality' || meeting),
          onMeetingEvent: emit,
        })).catch(async error=>{
          if(!media && !restored && !signal.aborted)await collect();
          throw error;
        });
        if((turn.plan || turn.planErrors.length) && !media && !restored)await collect();
        return {
          reply: turn.reply,
          plan: turn.plan,
          planErrors: turn.planErrors,
          costUsd: turn.raw.costUsd,
          totalCostUsd: hub.lead.totalCostUsd,
          sessionId: hub.lead.sessionId,
          agent: turn.agent,
          handoff: turn.handoff,
          meeting: result,
        };
      },
      media ? { files, mediaMode: media.mode } : undefined,
      creation ? creator : hub?.lead.readyAgent(),
      !!restored,
      creation ? undefined : scope,
    );
  }

  controlTask(dir: string, cid: string, command: TaskCommand) {
    const { controls, workspace } = this.get(dir);
    workspace.assertConversation(cid);
    this.previewRoot(dir);
    const state = workspace.state;
    const shown = state.liveTasks.find(t => t.task.id === command.taskId)?.control;
    if (!controls || state.activity !== 'running' || state.runId !== command.runId || shown?.token !== command.token)
      throw new Error('该任务操作已失效，请查看最新状态。');
    if (['resume', 'retry', 'handoff'].includes(command.action)) checkBudget(dir, 1);
    controls.dispatch(command);
  }

  execute(dir: string, messageId: string, resumeId: string | undefined, preflight: Preflight, retryId?: string) {
    if (this.coordinating(dir)) throw Error('请等待本次委托结束，或先停止协调。');
    const { hub, workspace } = this.forJob(dir);
    if (retryId && (resumeId || messageId)) throw new Error('重跑时无法同时执行其他计划。');
    const retry = retryId ? failedRetry(retryId, hub.cwd) : undefined;
    if (retryId && !retry) throw new Error('该记录没有可重跑的任务，请核对项目和交付记录。');
    if (resumeId) reconcileDecisions(hub.cwd, resumeId, workspace.state);
    const recovery = resumeId ? interrupted(resumeId, hub.cwd) : undefined;
    const plan: Plan | undefined = retry?.plan ?? (resumeId ? recovery?.plan : workspace.pendingPlan(messageId));
    if (!plan) throw new Error('检查点不存在或不属于这个项目。');
    const policy = this.policy(workspace);
    // A shared login may have several tasks and resume in a different order.
    const previous = new Map(
      (workspace.state.requests ?? [])
        .filter((c) => c.phase === 'interrupted' && c.runId === resumeId)
        .flatMap((c) => c.participants.map((p) => [p.taskId, c.stableId ?? c.id] as const)),
    );
    const ask = policy.assist;
    if (resumeId && previous.size && ask)
      policy.assist = (request, signal) => {
        const stableId = previous.get(request.taskId);
        previous.delete(request.taskId);
        return ask(stableId ? { ...request, stableId } : request, signal);
      };
    if (!resumeId && !retryId) checkBudget(dir, plan.tasks.length);
    const adaptive =
      workspace.state.messages.find((m) => m.id === messageId)?.adaptive ?? hub.config.adaptivePlanning.enabled;
    const cap = hub.config.adaptivePlanning.maxReviews;
    const reviewsLeft = recovery
      ? Math.max(0, Math.min(cap, recovery.data.reviewLimit ?? 0) - (recovery.data.planReviews?.length ?? 0))
      : adaptive
        ? cap
        : 0;
    return workspace.execute(
      messageId,
      plan,
      hub.config,
      hub.statuses,
      async ({ signal, emit, signals, overrides }) => {
        const batches = planWaves(plan);
        const isolation = await preflight(
          hub,
          signal,
          resumeId,
          retry?.plan,
          // A later review can add prerequisites and split a remaining batch.
          batches.length > 1 ? reviewsLeft : 0,
          hub.config.concurrency > 1 && batches.some((w) => w.length > 1),
          recovery?.data.jobs && Object.values(recovery.data.jobs).some((job) => 'waiting' in job)
            ? recovery.data.mode
            : undefined,
        );
        signal.throwIfAborted();
        const session = this.get(dir);
        const controls = new TaskControls();
        session.controls = controls;
        const conversationId = workspace.state.conversationId;
        let archive: Promise<void> | undefined;
        const result = await hub.execute(plan, {
          localReport: usageSettings(hub.cwd).localReport,
          controls,
          conversationId,
          isolation,
          manualReview: true,
          browserChecks: this.verifyPage?.(hub.cwd),
          permissions: policy,
          resumeRunId: resumeId,
          retryRunId: retryId,
          adaptive,
          onEvent: event => {
            if (event.type === 'run-done' && this.saveArtifacts) {
              const { runId, delivery } = event.result;
              if (delivery?.published || delivery?.outcome === 'pending') {
                archive = this.saveArtifacts(hub.cwd, runId, conversationId)
                  .catch(() => console.warn('交付快照未能保存。'))
                  .finally(() => this.archiving.delete(runId));
                this.archiving.set(runId, archive);
              }
            }
            emit(event);
          },
          signal,
          routingPool: this.routing,
          routingHistory: signals.history,
          overrides: resumeId ? undefined : overrides,
        }).finally(() => {
          if (session.controls === controls) session.controls = undefined;
        });
        await archive;
        return { ...result, totalCostUsd: hub.lead.totalCostUsd };
      },
      () => this.routing.snapshot(hub.cwd, hub.config),
    );
  }

  saveProjectTeam(dir: string, team: unknown) {
    // The project is already open, including when all previous members were offline.
    // Reopening here would probe the old team before even writing the new selection.
    const session = this.get(dir);
    this.assertFree(dir);
    saveTeam(dir, team);
    session.detection = undefined;
    if (session.hub) this.refresh(session.hub);
    this.consultations.notify(pathFor(dir));
  }

  connectionChanged(provider: ProviderId) {
    for (const [path, session] of this.sessions) {
      session.detection = undefined;
      session.connectionsChanged = true;
      if (session.hub && providerPaused(provider)) {
        session.hub.statuses = session.hub.statuses.map(s =>
          providerId(s.id) === provider ? pausedStatus(s.id) : s);
      }
      this.consultations.notify(path);
    }
  }

  async detect(dir?: string, ping = false) {
    const path = dir ? pathFor(dir) : undefined;
    const session = path ? this.sessions.get(path) : undefined;
    const config = loadConfig(dir);
    const enabled = dir && ping ? applyUsageSettings(config, usageSettings(dir)).enabledAgents : config.enabledAgents;
    const detection = Symbol();
    if (session) session.detection = detection;
    const statuses = await Hub.detect(createAdapters(config), ping, enabled);
    if (!session || !path) return statuses;
    const current = () => session.detection === detection && !session.workspace.busy && !this.hasWorkSession(path) &&
      this.sessions.get(path) === session && projectKey(path) === session.identity;
    if (!current()) return statuses;
    if (!session.hub &&
        statuses.some((s) => config.enabledAgents.includes(s.id) && s.installed && s.auth !== 'missing')) {
      await this.open(path);
      if (!current()) return statuses;
    }
    if (session.hub) {
      session.hub.statuses = statuses;
      session.connectionsChanged = false;
    }
    this.consultations.notify(path);
    return statuses;
  }

  updateContext(dir: string) {
    const session = this.sessions.get(pathFor(dir));
    if (session?.hub && projectKey(pathFor(dir)) === session.identity) this.refresh(session.hub);
  }
}
