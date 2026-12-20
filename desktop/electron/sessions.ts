import { canonicalPath } from '../../src/core/windowsPaths.js';
import { decideReview, type ReviewAction } from '../../src/core/review.js';
import { canSnapshot } from '../../src/core/snapshotRun.js';
import { resolve, sep } from 'node:path';
import { planWaves, createAdapters, expandHome, Hub, loadConfig, pickMode, RoutingPool, type Plan } from '../../src/core/index.js';
import { generateMedia, validateMedia } from '../../src/core/media.js';
import { inputKind, type MediaRequest } from '../../src/core/mediaTypes.js';
import type { WorkspaceAction, WorkspaceUpdate } from '../src/shared/types.js';
import { ProjectWorkspace } from '../src/shared/workspace.js';
import { conversationArchive, loadWorkspace, saveWorkspace, storeAsset, findAsset } from './workspaces.js';
import { failedRetry, interrupted } from '../../src/core/recovery.js';

interface Session {
  workspace: ProjectWorkspace;
  hub?: Hub;
  error?: string;
  opening?: Promise<void>;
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
) => Promise<'worktree' | 'snapshot' | 'in-place'>;

export class ProjectSessions {
  private readonly routing = new RoutingPool();
  private readonly sessions = new Map<string, Session>();
  private readonly deciding = new Set<string>();
  private readonly removing = new Set<string>();

  constructor(
    private readonly notify: (update: WorkspaceUpdate) => void,
    private readonly openHub: (path: string) => Promise<Hub> = (dir) => Hub.open(dir),
  ) {}

  get states() {
    return [...this.sessions.values()].map((s) => s.workspace.state);
  }
  get applyingReview() {
    return this.deciding.size > 0;
  }

  get busy() {
    return [...this.sessions.values()].some((s) => s.workspace.busy);
  }

  stopAll() {
    for (const { workspace } of this.sessions.values()) {
      if (workspace.state.jobId) workspace.action({ type: 'stop', jobId: workspace.state.jobId }, () => {});
    }
  }

  assertFree(dir: string) {
    const path = pathFor(dir);
    let root: string;
    try {
      root = canonicalPath(path);
    } catch {
      root = path;
    }
    if ([...this.removing].some((p) => overlaps(p, root))) throw new Error('正在移除这个项目。');
    if ([...this.deciding].some((p) => overlaps(p, root))) throw new Error('正在处理交付，请稍候。');
    for (const s of this.sessions.values()) {
      if (s.workspace.busy && (overlaps(root, s.root) || overlaps(path, s.workspace.state.path))) {
        throw new Error('这个目录或关联目录已有任务运行，请等待完成或先停止。');
      }
    }
    return root;
  }

  async decide(dir: string, runId: string, head: string, action: ReviewAction) {
    const root = this.assertFree(dir);
    this.deciding.add(root);
    try {
      const run = await decideReview(dir, runId, head, action);
      const session = this.sessions.get(dir);
      if (session?.workspace.state.runId === runId) session.hub?.lead.rememberDelivery(run);
      session?.workspace.applyReview(run);
      return run.delivery!;
    } finally {
      this.deciding.delete(root);
    }
  }

  async remove<T>(dir: string, remove: () => Promise<T>) {
    const root = this.assertFree(dir);
    this.removing.add(root);
    try {
      const result = await remove();
      this.sessions.delete(pathFor(dir));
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
    if (!session) {
      const saved = loadWorkspace(path);
      const workspace = new ProjectWorkspace(
        path,
        saved,
        this.notify,
        (data) => saveWorkspace(path, data),
        conversationArchive(path),
        () => this.sessions.get(path)?.hub?.serializeLead() ?? loadWorkspace(path)?.lead,
      );
      session = { workspace, root };
      this.sessions.set(path, session);
    }
    const entry = session;
    if (!entry.hub && !entry.opening) {
      entry.opening = this.openHub(path)
        .then((hub) => {
          const saved = loadWorkspace(path);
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
    return entry;
  }

  private refresh(hub: Hub) {
    const config = loadConfig(hub.cwd);
    const changed = JSON.stringify(config) !== JSON.stringify(hub.config);
    // Re-read the project's rules after other jobs may have changed them.
    hub.updateRuntime(config, changed ? createAdapters(config) : hub.adapters);
  }

  private get(dir: string) {
    const session = this.sessions.get(pathFor(dir));
    if (!session) throw new Error('请先打开项目。');
    return session;
  }

  previewRoot(dir:string){
    const session=this.get(dir);
    if (session.root!==canonicalPath(pathFor(dir))) throw new Error('项目的实际路径已改变，请重新打开项目。');
    return session.root;
  }

  private forJob(dir: string) {
    const session = this.get(dir);
    const { hub, workspace } = session;
    if (!hub) throw new Error(session.error || '请确认 Lead 已就绪。');
    const root = this.assertFree(dir);
    if (root !== session.root) throw new Error('项目的实际路径已改变，请重新打开应用。');
    // Freeze the running session, including its reviewer and adapters, until its job settles.
    this.refresh(hub);
    return { hub, workspace };
  }

  async getRouting(dir: string) {
    const { workspace } = this.get(dir);
    const cwd = workspace.state.path;
    const [signals, mode] = await Promise.all([
      this.routing.snapshot(cwd, loadConfig(cwd)),
      pickMode(cwd, 'auto', () => {}),
    ]);
    if (mode === 'in-place') {
      signals.snapshotAvailable = await canSnapshot(cwd);
      if (!signals.snapshotAvailable) signals.slotLimit = 1;
    }
    return signals;
  }

  action(dir: string, action: WorkspaceAction) {
    const { workspace, hub } = this.get(dir);
    if (this.deciding.has(this.get(dir).root) && action.type !== 'read') throw new Error('正在处理交付，请稍候。');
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

  chat(dir: string, text: string, reviseId?: string, conversationId?: string, media?: MediaRequest) {
    const session = this.get(dir);
    const { workspace } = session;
    workspace.assertConversation(conversationId);
    if (media) {
      if (!conversationId || reviseId) throw new Error('请在当前对话中发送附件或创作请求。');
      validateMedia(text, media);
      if (this.assertFree(dir) !== session.root) throw new Error('项目路径已改变。');
    }
    const creation = media && media.mode !== 'chat';
    if (media && creation && !media.mode.startsWith('google-') && !media.mode.startsWith('openai-')) {
      const id = media.mode === 'codex-image' ? 'codex' : media.mode === 'gemini-image' ? 'gemini' : (media.agent ?? 'codex');
      if (!loadConfig(dir).enabledAgents.includes(id)) throw new Error('请先在项目团队中启用 ' + id);
    }
    const hub = creation ? session.hub : this.forJob(dir).hub;
    const files = media?.files.map((f) => storeAsset(workspace.state, f.bytes, f.name, inputKind(f.name)));
    return workspace.chat(
      text,
      reviseId,
      async ({ signal, meeting, emit }) => {
        if (creation) {
          if (hub) this.refresh(hub);
          const output = await generateMedia(text, media, hub?.adapters ?? createAdapters(loadConfig(dir)), signal);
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
        const { turn, meeting: result } = await hub.chatWithMeeting(text, {
          files: media?.files,
          signal,
          meeting,
          onMeetingEvent: emit,
        });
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
      creation ? media.mode==='codex-image'?'codex':media.mode==='gemini-image'?'gemini':media.agent : hub?.lead.readyAgent(),
    );
  }

  execute(dir: string, messageId: string, resumeId: string | undefined, preflight: Preflight, retryId?: string) {
    const { hub, workspace } = this.forJob(dir);
    if (retryId && (resumeId || messageId)) throw new Error('重跑时无法同时执行其他计划。');
    const retry = retryId ? failedRetry(retryId, hub.cwd) : undefined;
    if (retryId && !retry) throw new Error('该记录没有可重跑的任务，请核对项目和交付记录。');
    const recovery = resumeId ? interrupted(resumeId, hub.cwd) : undefined;
    const plan: Plan | undefined = retry?.plan ?? (resumeId ? recovery?.plan : workspace.pendingPlan(messageId));
    if (!plan) throw new Error('检查点不存在或不属于这个项目。');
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
        const isolation = await preflight(
          hub,
          signal,
          resumeId,
          retry?.plan,
          plan.tasks.some((t) => t.dependsOn.length) ? reviewsLeft : 0,
          hub.config.concurrency > 1 && planWaves(plan).some(w => w.length > 1),
        );
        signal.throwIfAborted();
        const result = await hub.execute(plan, {
          isolation,
          manualReview: true,
          resumeRunId: resumeId,
          retryRunId: retryId,
          adaptive,
          onEvent: emit,
          signal,
          routingPool: this.routing,
          routingHistory: signals.history,
          overrides: resumeId ? undefined : overrides,
        });
        return { ...result, totalCostUsd: hub.lead.totalCostUsd };
      },
      () => this.routing.snapshot(hub.cwd, hub.config),
    );
  }

  async detect(dir?: string, ping = false) {
    const session = dir ? this.sessions.get(pathFor(dir)) : undefined;
    const config = loadConfig(dir);
    const statuses = await Hub.detect(createAdapters(config), ping, config.enabledAgents);
    if (session && !session.workspace.busy && this.sessions.get(pathFor(dir!)) === session) {
      if (!session.hub && statuses.some((s) => config.enabledAgents.includes(s.id) && s.installed && s.auth!=='missing')) await this.open(dir!);
      if (session.hub) session.hub.statuses = statuses;
    }
    return statuses;
  }

  updateContext(dir: string) {
    const hub = this.sessions.get(pathFor(dir))?.hub;
    if (hub) this.refresh(hub);
  }
}
