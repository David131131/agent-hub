import { leadIntent } from './leadIntent.js';
import { singleEdit } from './scheduling.js';
import { memoryContext } from './memoryStore.js';
import { applyUsageSettings } from './usage.js';
import { BudgetExceeded, checkBudget, meteredAdapters, usageSettings } from './usageStore.js';
import type { Ask, Interaction } from './assistance.js';
import { invalidWindowsName } from './windowsPaths.js';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { gitAvailable, ProjectSetupError } from './projectSetup.js';
import { join, resolve } from 'node:path';
import { createAdapters, requireAdapter, type AdapterMap } from './adapters/index.js';
import { expandHome, loadConfig, type HubConfig } from './config.js';
import { deliverySummary } from './delivery.js';
import { verificationFeedback } from './verification.js';
import { executePlan, type ExecuteOptions, type RunResult } from './executor.js';
import { saveNote } from './context.js';
import { commitAll, initRepo, isGitRepo } from './git.js';
import type { TurnTools } from './imageDelegation.js';
import { acceptsReference, withReferences } from './references/index.js';
import { chatRecipients } from './references/capabilities.js';
import { checkFiles, withChatFiles } from './attachments.js';
import { inputKind, type Upload } from './mediaTypes.js';
import { LeadSession, type LeadTurn, type SerializedLeadState } from './lead.js';
import { runKickoffMeeting, type MeetingEvent, type MeetingResult } from './meeting.js';
import { leadSystemPrompt, reviewPrompt } from './prompts.js';
import { remainingQuota } from './quotaCache.js';
import { reportSuffices } from './localReport.js';
import { pickNextAgent } from './quota.js';
import { availableAgents } from './router.js';
import {
  AGENT_IDS,
  DEFAULT_AGENT_IDS,
  agentMeta,
  isLocalAgent,
  memberStatuses,
  canWork,
  supportsRole,
  providerId,
  type AgentId,
  type AgentStatus,
  type Plan,
} from './types.js';

import { pausedStatus, providerPaused } from './providerAccess.js';

export interface HubOptions {
  config?: HubConfig;
  /** Swap in fake adapters (tests, or a future desktop app's own runners). */
  adapters?: AdapterMap;
  /** Send a tiny test prompt to each agent to confirm sign-in. Costs a little usage. */
  ping?: boolean;
  /** The desktop can populate disconnected account rows after the project is interactive. */
  teamFirst?: boolean;
}

export class TeamUnavailableError extends Error {
  constructor(readonly members: AgentStatus[], readonly localOnly: boolean) {
    super(localOnly
      ? '仅本地模式需要可用的本机模型。请先连接并在项目团队中启用。'
      : '没有已就绪的团队成员，请在「项目团队」切换成员，或在账号页完成安装和登录。');
  }
}

/**
 * Everything the CLI (and later the desktop app) needs: agent status, the lead
 * conversation, and plan execution. UIs only listen to events and render them.
 */
export class Hub {
  readonly lead: LeadSession;
  readonly config: HubConfig;

  private constructor(
    readonly cwd: string,
    private inputConfig: HubConfig,
    readonly adapters: AdapterMap,
    public statuses: AgentStatus[],
  ) {
    this.config = applyUsageSettings(inputConfig, usageSettings(cwd), availableAgents(statuses));
    this.lead = this.createLeadSession();
  }

  private createLeadSession(): LeadSession {
    return new LeadSession(requireAdapter(this.adapters, this.config.lead), this.cwd, (query) => this.systemPrompt(query), {
      adapters: this.adapters,
      config: this.config,
      getAvailable: () => new Set([...this.available()].filter((id) => supportsRole(id, 'lead'))),
    });
  }

  private available() {
    const remaining = remainingQuota(this.config);
    return availableAgents(
      this.statuses.filter((s) => this.config.enabledAgents.includes(s.id) && remaining[s.id] !== 0),
    );
  }

  restoreLead(state: SerializedLeadState): void {
    this.lead.restoreSession(state);
  }

  serializeLead(): SerializedLeadState {
    return this.lead.serialize();
  }

  static async open(dir: string, opts: HubOptions = {}): Promise<Hub> {
    const cwd = resolve(expandHome(dir));
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`目录不存在：${cwd}`);
    const config = opts.config ?? loadConfig(cwd);
    const adapters = opts.adapters ?? createAdapters(config);
    const mode = usageSettings(cwd);
    const selected = applyUsageSettings(config, mode);
    const team = opts.teamFirst && !opts.ping ? new Set(config.enabledAgents.map(providerId)) : undefined;
    const statuses = await Hub.detect(adapters, opts.ping, selected.enabledAgents,
      team ? id => team.has(providerId(id)) || providerPaused(id) : undefined);
    const members = statuses.filter((s) => selected.enabledAgents.includes(s.id));
    if (!members.some((s) => s.installed && s.auth !== 'missing'))
      throw new TeamUnavailableError(members, mode.mode === 'local-only');
    return new Hub(cwd, config, meteredAdapters(cwd, adapters, config), statuses);
  }

  static async detect(
    adapters: AdapterMap,
    ping = false,
    enabled: readonly AgentId[] = DEFAULT_AGENT_IDS,
    include?: (id: AgentId) => boolean,
  ): Promise<AgentStatus[]> {
    // Probe the first enabled target per account. Local models still need their
    // individual non-inference readiness checks, even when sharing a server.
    const localMembers = enabled.filter(id => isLocalAgent(id) && providerId(id) !== id);
    const probes = [...AGENT_IDS, ...localMembers].flatMap(id => {
      if (include && !include(id)) return [];
      const selected = enabled.find(member => providerId(member) === providerId(id));
      const test = ping && !!selected && (!isLocalAgent(id) || selected === id);
      const target = test && selected && adapters[selected] ? selected : id;
      const adapter = adapters[target];
      if (!adapter) return [];
      const name = adapters[id]?.name ?? agentMeta(id).name;
      // A broken adapter must not prevent opening projects or connecting other accounts.
      const probe = async (): Promise<AgentStatus> => {
        if (providerPaused(id)) return pausedStatus(id);
        try {
          const { pingPassed, pingTarget: _target, pingModel, ...raw } = await adapter.detect({ ping: test });
          const status = { ...raw, id, name };
          if (!test || pingPassed === false || !status.installed || status.auth !== 'ok') return status;
          return {
            ...status,
            pingTarget: target,
            pingModel,
            pingPassed: target === id,
            detail: target === id ? status.detail : '账号已连通，本次测试了成员 ' + target + '。',
          };
        } catch {
          return { id, name, installed: false, auth: 'missing', detail: name + ' 检测失败，请检查连接设置后重新检测。' };
        }
      };
      return [probe()];
    });
    return memberStatuses((await Promise.all(probes)).map(s => providerPaused(s.id) ? pausedStatus(s.id) : s), enabled);
  }

  private systemPrompt(query: string): string {
    return leadSystemPrompt({ query, cwd: this.cwd, config: this.config, adapters: this.adapters, statuses: this.statuses });
  }

  /** Talk to the lead. The reply may carry a plan for you to approve. */
  chat(
    message: string,
    signal?: AbortSignal,
    files: Upload[] = [],
    assist?: Ask,
    restored?: Interaction,
    tools?: TurnTools,
  ): Promise<LeadTurn> {
    if (tools?.recipient && files.length) {
      const member = tools.recipient;
      if (member !== this.lead.activeAgent || this.lead.readyAgent() !== member)
        throw Error('附件接收成员已变化或不可用，请核对后重新发送。');
      checkFiles(files, 'chat');
      const direct = files.filter(f => acceptsReference(member, f.name));
      const mediated = files.filter(f => !acceptsReference(member, f.name));
      if (mediated.some(f => ['image', 'text'].includes(inputKind(f.name))))
        throw Error('当前成员不支持所选附件，请检查格式或更换成员。');
      // Avoid paying one reader if a later file cannot be delivered. A Gemini
      // Lead, for example, reads audio itself even when Claude reads a PDF.
      const ready = availableAgents(this.statuses);
      for (const id of chatRecipients(member, this.config.enabledAgents, files)) {
        if (!this.config.enabledAgents.includes(id) || !ready.has(id) || !this.adapters[id])
          throw Error('附件接收成员已变化或不可用，请核对后重新发送。');
        tools.verifyRecipient?.(id);
      }
      return withChatFiles(mediated, this.adapters, signal, context =>
        withReferences(member, direct, signal, (extra, images, referenceFiles) => {
          tools.verifyRecipient?.(member);
          return this.lead.send(message, signal, images, assist, restored, 'lead',
            { ...tools, attachments: context + extra, referenceFiles });
        }), this.config.enabledAgents, tools);
    }
    if (!files.length && tools) return this.lead.send(message, signal, undefined, assist, restored, 'lead', tools);
    return withChatFiles(
      files,
      this.adapters,
      signal,
      (context, images) => this.lead.send(message + context, signal, images, assist, restored),
      this.config.enabledAgents,
    );
  }

  /**
   * Talk to the lead and, when a valid plan is drafted and `opts.meeting` is true,
   * hold a read-only kickoff meeting with all other available agents before returning
   * the final synthesized plan.
   */
  async chatWithMeeting(
    message: string,
    opts: {
      files?: Upload[];
      tools?: TurnTools;
      assist?: Ask;
      restored?: Interaction;
      meeting?: boolean;
      onMeetingEvent?: (e: MeetingEvent) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ turn: LeadTurn; meeting: MeetingResult | null }> {
    const initial = await this.chat(message, opts.signal, opts.files, opts.assist, opts.restored, opts.tools);
    const meeting = this.config.workMode !== 'economy' && (opts.meeting ?? this.config.workMode === 'quality');
    if (!meeting || !initial.plan || initial.planErrors.length || leadIntent(message) !== 'normal' ||
        (opts.meeting !== true && singleEdit(message))) {
      return { turn: initial, meeting: null };
    }
    const available = this.available();
    const peers = this.config.enabledAgents.filter(
      (id) => id !== initial.agent && supportsRole(id, 'review') && available.has(id),
    );
    if (!peers.length) return { turn: initial, meeting: null };
    // Keep the draft if the optional meeting and synthesis would exceed the daily budget.
    try {
      checkBudget(this.cwd, peers.length + 1);
    } catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
      return {
        turn: { ...initial, reply: initial.reply + '\n\n已保留初步计划，跳过全员评审。' + e.message },
        meeting: null,
      };
    }
    const outcome = await runKickoffMeeting({
      goal: message,
      initialTurn: initial,
      leadAgent: initial.agent,
      enabled: this.config.enabledAgents,
      compact: this.config.compactContext,
      lead: this.lead,
      cwd: this.cwd,
      adapters: this.adapters,
      available,
      onEvent: opts.onMeetingEvent,
      signal: opts.signal,
    });
    // The original Lead owns the sole image proposal. Reviewers cannot add
    // extra calls, change the selected account or override the user's scope.
    if (initial.image && !outcome.turn.planErrors.length) outcome.turn.image = initial.image;
    return outcome;
  }

  /** Swap updated config/adapters without losing the ongoing lead conversation sessionId, history or cost. */
  updateRuntime(config: HubConfig, adapters?: AdapterMap): void {
    const prev = this.lead.serialize();
    const changed = JSON.stringify(config) !== JSON.stringify(this.inputConfig);
    if (changed) {
      this.statuses = this.statuses.map(status => {
        if (!status.pingTarget) return status;
        const { pingPassed, pingTarget, pingModel, ...account } = status;
        return { ...account, detail: '配置已更改，当前模型尚未测试。' };
      });
    }
    this.statuses = memberStatuses(this.statuses, config.enabledAgents);
    (this as { config: HubConfig }).config = applyUsageSettings(
      config, usageSettings(this.cwd), availableAgents(this.statuses),
    );
    this.inputConfig = config;
    if (adapters || changed) {
      (this as { adapters: AdapterMap }).adapters = meteredAdapters(this.cwd, adapters ?? createAdapters(config), config);
    }
    const nextLead = this.createLeadSession();
    nextLead.restoreSession(prev);
    (this as { lead: LeadSession }).lead = nextLead;
  }

  async execute(
    plan: Plan,
    opts: Omit<ExecuteOptions, 'cwd' | 'config' | 'adapters' | 'available' | 'planningAgent'> & {
      review?: boolean;
      localReport?: boolean;
    } = {},
  ): Promise<{ run: RunResult; review?: string; reviewer?: AgentId }> {
    const available = this.available();
    if (!this.config.enabledAgents.some(id => canWork(this.config, id)))
      throw new Error('当前团队只支持对话、规划和评审，请添加执行成员后再运行。');
    if (!opts.resumeRunId && !opts.retryRunId) checkBudget(this.cwd, plan.tasks.length);
    const run = await executePlan(plan, {
      cwd: this.cwd,
      config: this.config,
      adapters: this.adapters,
      available,
      onEvent: opts.onEvent,
      conversationId: opts.conversationId,
      browserChecks: opts.browserChecks,
      signal: opts.signal,
      isolation: opts.isolation,
      manualReview: opts.manualReview,
      permissions: opts.permissions,
      taskReferences: opts.taskReferences,
      controls: opts.controls,
      resumeRunId: opts.resumeRunId,
      retryRunId: opts.retryRunId,
      adaptive: opts.adaptive,
      planningAgent: this.lead.activeAgent,
      routingPool: opts.routingPool,
      routingHistory: opts.routingHistory,
      overrides: opts.overrides,
    });
    this.lead.rememberDelivery(run);
    const wantReview = opts.review ?? this.config.review;
    if (!wantReview || opts.signal?.aborted) return { run };
    if (opts.localReport && opts.review === undefined && !opts.retryRunId && !opts.resumeRunId &&
        run.delivery && reportSuffices(plan, run)) {
      return { run: { ...run, delivery: { ...run.delivery, localReport: true } } };
    }

    const latest = remainingQuota(this.config);
    for (const id of available) if (latest[id] === 0 || !supportsRole(id, 'review')) available.delete(id);
    const preferred = this.config.reviewer;
    const tried = new Set<AgentId>();
    let candidate: AgentId | undefined = available.has(preferred)
      ? preferred
      : pickNextAgent(tried, this.config, available);
    const notes = memoryContext(this.cwd, plan.goal || plan.summary, this.config.workMode === 'economy' ? 380 : 750);
    const basePrompt = (reviewer:AgentId) => notes +
      reviewPrompt(
        run.effectivePlan ?? plan,
        run.results,
        this.config.compactContext,
        this.config.workMode === 'economy',
        reviewer,
        this.config.verification.enabled ? this.config.verification.mode ?? 'smart' : undefined,
      ) +
      (run.delivery
        ? `\n\n系统交付结果：${deliverySummary(run.delivery)}。${(run.delivery.error ?? '').slice(0,600)}\n${verificationFeedback(run.delivery.verification.checks)}`
        : '');
    let lastError = '';

    while (candidate) {
      tried.add(candidate);
      try {
        opts.onEvent?.({ type: 'review-start', agent: candidate });
        const handoffNote = lastError ? '上一位总结人额度不足或不可用，请接手。\n' : '';
        // A standalone read-only call avoids re-sending the entire lead conversation
        // and prevents a reviewer from accidentally producing a second plan.
        const res = await requireAdapter(this.adapters, candidate).run(handoffNote + basePrompt(candidate), {
          usageTag: { kind: 'review', runId: run.runId, handoff: tried.size > 1 },
          cwd: run.delivery?.outcome === 'pending' ? run.delivery.candidateDir! : this.cwd,
          mode: 'readonly',
          timeoutMs: 3 * 60_000,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.error ?? '总结失败');
        const reply = (res.structured as { reply?: string } | undefined)?.reply;
        const review = (reply || res.text).trim();
        if (!review) throw new Error('总结为空');
        writeFileSync(join(run.logDir, 'review.md'), review);
        writeFileSync(join(run.logDir, 'review-meta.json'), JSON.stringify({ reviewer: candidate }, null, 2));
        return { run, review, reviewer: candidate };
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          return { run, review: '已保留交付结果，跳过总结。' + e.message, reviewer: candidate };
        }
        lastError = (e as Error).message;
        if (opts.signal?.aborted) break;
        candidate = pickNextAgent(tried, this.config, available);
      }
    }
    if (opts.signal?.aborted) return { run, review: '已停止总结。执行与验收结果见报告。', reviewer: preferred };
    return { run, review: `（所有可用 agent 总结均失败：${lastError || '无可用 agent'}）`, reviewer: preferred };
  }
}

export interface CreateProjectOptions {
  name: string;
  /** Optional existing local folder/repo to attach instead of creating under projectsDir. */
  existingDir?: string;
  /** New project context, or a private Agent Hub note on import. */
  context?: string;
  /** Initialize a git repo if the target folder is not one yet. Defaults to true only for new projects. */
  initGit?: boolean;
}

/** Create or register a project folder with git and PROJECT.md, ready for parallel work. */
export async function createProject(nameOrOpts: string | CreateProjectOptions, config: HubConfig): Promise<string> {
  const opts: CreateProjectOptions = typeof nameOrOpts === 'string' ? { name: nameOrOpts } : nameOrOpts;
  const name = opts.name.trim();
  if (!name || name === '.' || name === '..') throw new Error('请输入项目名称');
  if (!/^[\w.\- \u4e00-\u9fff]+$/.test(name)) throw new Error('项目名只能包含字母、数字、中文、空格和 . _ -');

  const initGit = opts.initGit !== false;
  const hasContext = !!(opts.context && opts.context.trim());
  const defaultProjectMd = `# ${name}\n\n${
    hasContext
      ? opts.context!.trim()
      : '这里写项目的目标、技术栈和约定。Agent Hub 会把这个文件交给每个 agent，让大家遵守同一套规则。'
  }\n`;

  if (opts.existingDir && opts.existingDir.trim()) {
    const dir = resolve(expandHome(opts.existingDir.trim()));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`本地仓库目录不存在：${dir}`);
    if (hasContext) saveNote(dir, opts.context!);
    if (opts.initGit === true && !(await isGitRepo(dir))) {
      await initRepo(dir);
      await commitAll(dir, 'Initial commit (Agent Hub)');
    }
    return dir;
  }

  if (process.platform === 'win32' && invalidWindowsName(name))
    throw new Error('Windows 不支持此文件夹名称，请避开设备保留名和末尾的点。');
  const dir = join(expandHome(config.projectsDir), name);
  if (existsSync(dir)) throw new Error(`已存在：${dir}`);
  if (initGit && !(await gitAvailable())) throw Error('未找到可用的 Git。请安装 Git，或取消初始化后再创建。');
  mkdirSync(expandHome(config.projectsDir), { recursive: true });
  // Claim the final directory exclusively even if a second window started creation during preflight.
  mkdirSync(dir);
  writeFileSync(join(dir, 'PROJECT.md'), defaultProjectMd, { flag: 'wx' });
  if (initGit) {
    try {
      await initRepo(dir);
      await commitAll(dir, 'Add PROJECT.md');
    } catch (error) {
      throw new ProjectSetupError(dir, error);
    }
  }
  return dir;
}
