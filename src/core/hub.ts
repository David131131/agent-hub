import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAdapters, type AdapterMap } from './adapters/index.js';
import { expandHome, loadConfig, type HubConfig } from './config.js';
import { deliverySummary } from './delivery.js';
import { executePlan, type ExecuteOptions, type RunResult } from './executor.js';
import { saveNote } from './context.js';
import { commitAll, initRepo, isGitRepo } from './git.js';
import { withChatFiles } from './attachments.js';
import type { Upload } from './mediaTypes.js';
import { LeadSession, type LeadTurn, type SerializedLeadState } from './lead.js';
import { runKickoffMeeting, type MeetingEvent, type MeetingResult } from './meeting.js';
import { leadSystemPrompt, reviewPrompt } from './prompts.js';
import { pickNextAgent } from './quota.js';
import { availableAgents } from './router.js';
import { AGENT_IDS, type AgentId, type AgentStatus, type Plan } from './types.js';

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
    this.lead = this.createLeadSession();
  }

  private createLeadSession(): LeadSession {
    return new LeadSession(this.adapters[this.config.lead], this.cwd, this.systemPrompt(), {
      adapters: this.adapters,
      config: this.config,
      getAvailable: () => availableAgents(this.statuses),
    });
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
    const statuses = await Hub.detect(adapters, opts.ping);
    const lead = statuses.find((s) => s.id === config.lead)!;
    if (!lead.installed) {
      throw new Error(
        `没有找到 Claude Code（${lead.detail ?? ''}）。它是负责和你对话的 lead，请先安装：agent-hub install claude`,
      );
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
  chat(message: string, signal?: AbortSignal, files: Upload[] = []): Promise<LeadTurn> {
    return withChatFiles(files, this.adapters, signal, (context, images) =>
      this.lead.send(message + context, signal, images),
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
      meeting?: boolean;
      onMeetingEvent?: (e: MeetingEvent) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ turn: LeadTurn; meeting: MeetingResult | null }> {
    const initial = await this.chat(message, opts.signal, opts.files);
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

  /** Swap updated config/adapters without losing the ongoing lead conversation sessionId, history or cost. */
  updateRuntime(config: HubConfig, adapters: AdapterMap): void {
    const prev = this.lead.serialize();
    (this as { config: HubConfig }).config = config;
    (this as { adapters: AdapterMap }).adapters = adapters;
    const nextLead = this.createLeadSession();
    nextLead.restoreSession(prev);
    (this as { lead: LeadSession }).lead = nextLead;
  }

  async execute(
    plan: Plan,
    opts: Omit<ExecuteOptions, 'cwd' | 'config' | 'adapters' | 'available' | 'planningAgent'> & {
      review?: boolean;
    } = {},
  ): Promise<{ run: RunResult; review?: string; reviewer?: AgentId }> {
    const available = availableAgents(this.statuses);
    const run = await executePlan(plan, {
      cwd: this.cwd,
      config: this.config,
      adapters: this.adapters,
      available,
      onEvent: opts.onEvent,
      signal: opts.signal,
      isolation: opts.isolation,
      resumeRunId: opts.resumeRunId,
      retryRunId: opts.retryRunId,
      adaptive: opts.adaptive,
      planningAgent: this.lead.activeAgent,
      routingPool: opts.routingPool,
      routingHistory: opts.routingHistory,
      overrides: opts.overrides,
    });
    const wantReview = opts.review ?? this.config.review;
    if (!wantReview || opts.signal?.aborted) return { run };

    const preferred = this.config.reviewer ?? 'gemini';
    const tried = new Set<AgentId>();
    let candidate: AgentId | undefined = available.has(preferred)
      ? preferred
      : pickNextAgent(tried, this.config, available);
    const basePrompt =
      reviewPrompt(run.effectivePlan ?? plan, run.results) +
      (run.delivery
        ? `\n\n系统交付结果：${deliverySummary(run.delivery)}。${run.delivery.error ?? ''}\n${run.delivery.verification.checks.map((c) => c.name + ' · ' + c.state).join('\n')}`
        : '');
    let lastError = '';

    while (candidate) {
      tried.add(candidate);
      try {
        let review: string;
        const handoffNote = lastError
          ? `（上一位负责总结的 agent 不可用或额度不足：${lastError}，请你接手完成以下工作总结。）\n\n`
          : '';
        if (candidate === this.lead.activeAgent) {
          review = (await this.lead.send(`${handoffNote}${basePrompt}`, opts.signal)).reply;
        } else {
          const res = await this.adapters[candidate].run(`${handoffNote}${basePrompt}`, {
            cwd: this.cwd,
            mode: 'readonly',
            timeoutMs: 3 * 60_000,
            signal: opts.signal,
          });
          if (!res.ok) throw new Error(res.error ?? '总结失败');
          review = res.text.trim();
        }
        writeFileSync(join(run.logDir, 'review.md'), review);
        writeFileSync(join(run.logDir, 'review-meta.json'), JSON.stringify({ reviewer: candidate }, null, 2));
        return { run, review, reviewer: candidate };
      } catch (e) {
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

  const dir = join(expandHome(config.projectsDir), name);
  if (existsSync(dir)) throw new Error(`已存在：${dir}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'PROJECT.md'), defaultProjectMd);
  if (initGit) {
    await initRepo(dir);
    await commitAll(dir, 'Add PROJECT.md');
  }
  return dir;
}
