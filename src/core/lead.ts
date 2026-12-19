import type { AdapterMap, AgentAdapter } from './adapters/index.js';
import type { HubConfig } from './config.js';
import type { RunResult } from './executor.js';
import { extractJson } from './json.js';
import { LEAD_REPLY_SCHEMA, normalizePlan } from './plan.js';
import { reviewPrompt } from './prompts.js';
import { isQuotaOrRateLimitError, leadHandoffPrompt, pickNextAgent } from './quota.js';
import type { AgentId, AgentRunResult, LeadReply, Plan } from './types.js';

export interface HistoryMessage {
  role: 'user' | 'assistant';
  agent?: AgentId;
  text: string;
}

export interface LeadHandoffInfo {
  fromAgent: AgentId;
  toAgent: AgentId;
  reason: string;
}

export interface LeadTurn extends LeadReply {
  /** Problems with a plan the lead sent, if it was rejected. */
  planErrors: string[];
  raw: AgentRunResult;
  /** Which agent actually answered this turn (may differ from config.lead after a handoff). */
  agent: AgentId;
  /** Set if a quota/rate-limit handoff occurred during this turn. */
  handoff?: LeadHandoffInfo;
}

export interface SerializedLeadState {
  sessionId?: string;
  activeAgent?: AgentId;
  totalCostUsd?: number;
  history?: HistoryMessage[];
}

export interface LeadSessionOptions {
  timeoutMs?: number;
  /** Optional adapter map & fallback routing for automatic Lead handoff when quota runs out. */
  adapters?: AdapterMap;
  config?: HubConfig;
  getAvailable?: () => Set<AgentId>;
  onHandoff?: (info: LeadHandoffInfo) => void;
}

/**
 * The conversation you have with the lead (defaults to Claude). Keeps both the CLI
 * sessionId and a portable transcript so if the active lead hits quota, another agent
 * can immediately read the prior conversation and take over seamlessly.
 */
export class LeadSession {
  sessionId?: string;
  totalCostUsd = 0;
  activeAgent: AgentId;
  history: HistoryMessage[] = [];

  private readonly timeoutMs: number;
  private readonly adapters?: AdapterMap;
  private readonly config?: HubConfig;
  private readonly getAvailable?: () => Set<AgentId>;
  private readonly onHandoff?: (info: LeadHandoffInfo) => void;

  constructor(
    private readonly adapter: AgentAdapter,
    private readonly cwd: string,
    private readonly systemPrompt: string,
    timeoutMsOrOpts: number | LeadSessionOptions = 10 * 60_000,
  ) {
    this.activeAgent = adapter.id;
    if (typeof timeoutMsOrOpts === 'number') {
      this.timeoutMs = timeoutMsOrOpts;
    } else {
      this.timeoutMs = timeoutMsOrOpts.timeoutMs ?? 10 * 60_000;
      this.adapters = timeoutMsOrOpts.adapters;
      this.config = timeoutMsOrOpts.config;
      this.getAvailable = timeoutMsOrOpts.getAvailable;
      this.onHandoff = timeoutMsOrOpts.onHandoff;
    }
  }

  reset(): void {
    this.sessionId = undefined;
    this.activeAgent = this.adapter.id;
    this.history = [];
    this.totalCostUsd = 0;
  }

  /** Restore prior chat memory after an app restart. */
  restoreSession(state: SerializedLeadState): void {
    if (state.sessionId !== undefined) this.sessionId = state.sessionId;
    if (state.activeAgent) this.activeAgent = state.activeAgent;
    if (typeof state.totalCostUsd === 'number') this.totalCostUsd = state.totalCostUsd;
    if (Array.isArray(state.history)) this.history = state.history.slice(-40);
  }

  serialize(): SerializedLeadState {
    return {
      sessionId: this.sessionId,
      activeAgent: this.activeAgent,
      totalCostUsd: this.totalCostUsd,
      history: this.history.slice(-40),
    };
  }

  private adapterFor(id: AgentId): AgentAdapter {
    return this.adapters?.[id] ?? this.adapter;
  }

  private async callAgent(
    agentId: AgentId,
    prompt: string,
    resumeId: string | undefined,
    signal?: AbortSignal,
    images?: string[],
  ): Promise<AgentRunResult> {
    const r = await this.adapterFor(agentId).run(prompt, {
      cwd: this.cwd,
      mode: 'readonly',
      schema: LEAD_REPLY_SCHEMA,
      images,
      systemPrompt: this.systemPrompt,
      resumeId,
      timeoutMs: this.timeoutMs,
      signal,
    });
    // With --resume, Claude reports the whole conversation's cost so far.
    if (agentId === 'claude' && r.costUsd !== undefined) this.totalCostUsd = r.costUsd;
    return r;
  }

  async send(message: string, signal?: AbortSignal, images?: string[]): Promise<LeadTurn> {
    const tried = new Set<AgentId>();
    let currentAgent: AgentId = this.activeAgent;
    const needsTranscript = (!this.sessionId || this.activeAgent === 'codex') && this.history.length > 0;
    let promptToSend = needsTranscript
      ? leadHandoffPrompt({
          previousAgent: this.activeAgent,
          reason: this.sessionId ? '保持上下文' : '继续之前的会话',
          history: this.history,
          latestMessage: message,
        })
      : message;
    let handoff: LeadHandoffInfo | undefined;

    for (;;) {
      tried.add(currentAgent);
      const resumeId = currentAgent === this.activeAgent ? this.sessionId : undefined;
      const raw = await this.callAgent(currentAgent, promptToSend, resumeId, signal, images);
      signal?.throwIfAborted();

      if (raw.ok) {
        if (raw.sessionId) this.sessionId = raw.sessionId;
        else if (currentAgent !== this.activeAgent) this.sessionId = undefined;
        this.activeAgent = currentAgent;

        const data = (raw.structured ?? extractJson(raw.text)) as { reply?: unknown; plan?: unknown } | undefined;
        let reply: string;
        let plan: Plan | null = null;
        let planErrors: string[] = [];

        if (!data || typeof data !== 'object' || typeof data.reply !== 'string') {
          reply = raw.text || '负责人未返回有效内容';
          planErrors = ['负责人返回格式异常，请重新生成计划'];
        } else {
          reply = typeof data.reply === 'string' ? data.reply : raw.text;
          if (data.plan != null) {
            const norm = normalizePlan(data.plan);
            plan = norm.plan;
            planErrors = norm.errors;
          }
        }

        this.history.push({ role: 'user', text: message });
        this.history.push({ role: 'assistant', agent: currentAgent, text: reply });
        if (this.history.length > 40) this.history = this.history.slice(-40);

        return { reply, plan, planErrors, raw, agent: currentAgent, handoff };
      }

      const canHandoff =
        !signal?.aborted &&
        this.adapters &&
        this.config &&
        this.getAvailable &&
        isQuotaOrRateLimitError(raw.error, raw.text);

      if (!canHandoff) {
        throw new Error(`Lead（${currentAgent}）出错：${raw.error ?? '未知错误'}`);
      }

      const next = pickNextAgent(tried, this.config!, this.getAvailable!());
      if (!next) {
        throw new Error(`Lead（${currentAgent}）额度不足，且没有其他可用模型接手：${raw.error ?? '未知错误'}`);
      }

      handoff = { fromAgent: currentAgent, toAgent: next, reason: raw.error ?? '额度不足或达到速率限制' };
      this.onHandoff?.(handoff);
      promptToSend = leadHandoffPrompt({
        previousAgent: currentAgent,
        reason: handoff.reason,
        history: this.history,
        latestMessage: message,
      });
      this.sessionId = undefined;
      currentAgent = next;
    }
  }

  /** Hand the team's results back to the lead for review and a summary for the user. */
  async review(plan: Plan, run: RunResult, signal?: AbortSignal): Promise<string> {
    const turn = await this.send(reviewPrompt(plan, run.results), signal);
    return turn.reply;
  }
}
