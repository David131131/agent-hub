import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAdapters, type AdapterMap } from './adapters/index.js';
import { expandHome, loadConfig, type HubConfig } from './config.js';
import { executePlan, type HubEvent, type IsolationMode, type RunResult } from './executor.js';
import { commitAll, initRepo } from './git.js';
import { LeadSession, type LeadTurn } from './lead.js';
import { runKickoffMeeting, type MeetingEvent, type MeetingResult } from './meeting.js';
import { leadSystemPrompt } from './prompts.js';
import { availableAgents } from './router.js';
import { AGENT_IDS, type AgentStatus, type Plan } from './types.js';

export interface HubOptions {
  config?: HubConfig;
  /** Swap in fake adapters (tests, or a future desktop app's own runners). */
  adapters?: AdapterMap;
  /** Send a tiny test prompt to each agent to confirm sign-in. Costs a little usage. */
  ping?: boolean;
}

/**
 * Everything the CLI (and later the desktop app) needs: agent status, the lead
 * conversation, and plan execution. UIs only listen to events and render them.
 */
export class Hub {
  readonly lead: LeadSession;

  private constructor(
    readonly cwd: string,
    readonly config: HubConfig,
    readonly adapters: AdapterMap,
    public statuses: AgentStatus[],
  ) {
    this.lead = new LeadSession(adapters[config.lead], cwd, this.systemPrompt());
  }

  static async open(dir: string, opts: HubOptions = {}): Promise<Hub> {
    const cwd = resolve(expandHome(dir));
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`目录不存在：${cwd}`);
    const config = opts.config ?? loadConfig(cwd);
    const adapters = opts.adapters ?? createAdapters(config);
    const statuses = await Hub.detect(adapters, opts.ping);
    const lead = statuses.find((s) => s.id === config.lead)!;
    if (!lead.installed) {
      throw new Error(`没有找到 Claude Code（${lead.detail ?? ''}）。它是负责和你对话的 lead，请先安装：agent-hub install claude`);
    }
    return new Hub(cwd, config, adapters, statuses);
  }

  static detect(adapters: AdapterMap, ping = false): Promise<AgentStatus[]> {
    return Promise.all(AGENT_IDS.map((id) => adapters[id].detect({ ping })));
  }

  private systemPrompt(): string {
    return leadSystemPrompt({ cwd: this.cwd, config: this.config, adapters: this.adapters, statuses: this.statuses });
  }

  /** Talk to the lead. The reply may carry a plan for you to approve. */
  chat(message: string, signal?: AbortSignal): Promise<LeadTurn> {
    return this.lead.send(message, signal);
  }

  /**
   * Talk to the lead and, when a valid plan is drafted and `opts.meeting` is true,
   * hold a read-only kickoff meeting with all other available agents before returning
   * the final synthesized plan.
   */
  async chatWithMeeting(
    message: string,
    opts: { meeting?: boolean; onMeetingEvent?: (e: MeetingEvent) => void; signal?: AbortSignal } = {},
  ): Promise<{ turn: LeadTurn; meeting: MeetingResult | null }> {
    const initial = await this.lead.send(message, opts.signal);
    if (!opts.meeting || !initial.plan || initial.planErrors.length) {
      return { turn: initial, meeting: null };
    }
    const available = availableAgents(this.statuses);
    const hasPeers = AGENT_IDS.some((id) => id !== this.config.lead && available.has(id));
    if (!hasPeers) return { turn: initial, meeting: null };
    return runKickoffMeeting({
      goal: message,
      initialTurn: initial,
      leadAgent: this.config.lead,
      lead: this.lead,
      cwd: this.cwd,
      adapters: this.adapters,
      available,
      onEvent: opts.onMeetingEvent,
      signal: opts.signal,
    });
  }

  /** Swap updated config/adapters without losing the ongoing lead conversation sessionId or cost. */
  updateRuntime(config: HubConfig, adapters: AdapterMap): void {
    const prevSession = this.lead.sessionId;
    const prevCost = this.lead.totalCostUsd;
    (this as { config: HubConfig }).config = config;
    (this as { adapters: AdapterMap }).adapters = adapters;
    const nextLead = new LeadSession(adapters[config.lead], this.cwd, this.systemPrompt());
    nextLead.sessionId = prevSession;
    nextLead.totalCostUsd = prevCost;
    (this as { lead: LeadSession }).lead = nextLead;
  }

  async execute(
    plan: Plan,
    opts: { onEvent?: (e: HubEvent) => void; signal?: AbortSignal; isolation?: 'auto' | IsolationMode; review?: boolean } = {},
  ): Promise<{ run: RunResult; review?: string }> {
    const run = await executePlan(plan, {
      cwd: this.cwd,
      config: this.config,
      adapters: this.adapters,
      available: availableAgents(this.statuses),
      onEvent: opts.onEvent,
      signal: opts.signal,
      isolation: opts.isolation,
    });
    const wantReview = opts.review ?? this.config.review;
    if (!wantReview || opts.signal?.aborted) return { run };
    try {
      const review = await this.lead.review(plan, run, opts.signal);
      writeFileSync(join(run.logDir, 'review.md'), review);
      return { run, review };
    } catch (e) {
      return { run, review: `（Claude 审查失败：${(e as Error).message}）` };
    }
  }
}

/** Create a project folder with git, ready for parallel work. */
export async function createProject(name: string, config: HubConfig): Promise<string> {
  if (!/^[\w.\- \u4e00-\u9fff]+$/.test(name)) throw new Error('项目名只能包含字母、数字、中文、空格和 . _ -');
  const dir = join(expandHome(config.projectsDir), name);
  if (existsSync(dir)) throw new Error(`已存在：${dir}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'PROJECT.md'),
    `# ${name}\n\n这里写项目的目标、技术栈和约定。Agent Hub 会把这个文件交给每个 agent，让大家遵守同一套规则。\n`,
  );
  await initRepo(dir);
  await commitAll(dir, 'Add PROJECT.md');
  return dir;
}
