import type { AgentAdapter } from './adapters/index.js';
import type { RunResult } from './executor.js';
import { extractJson } from './json.js';
import { LEAD_REPLY_SCHEMA, normalizePlan } from './plan.js';
import { reviewPrompt } from './prompts.js';
import type { AgentRunResult, LeadReply, Plan } from './types.js';

export interface LeadTurn extends LeadReply {
  /** Problems with a plan the lead sent, if it was rejected. */
  planErrors: string[];
  raw: AgentRunResult;
}

/**
 * The conversation you have with the lead (Claude). One Claude session is kept for the
 * whole chat, so the lead remembers what you said and what the team did.
 */
export class LeadSession {
  sessionId?: string;
  totalCostUsd = 0;

  constructor(
    private readonly adapter: AgentAdapter,
    private readonly cwd: string,
    private readonly systemPrompt: string,
    private readonly timeoutMs = 10 * 60_000,
  ) {}

  private async call(prompt: string, signal?: AbortSignal): Promise<AgentRunResult> {
    const r = await this.adapter.run(prompt, {
      cwd: this.cwd,
      mode: 'readonly',
      schema: LEAD_REPLY_SCHEMA,
      systemPrompt: this.systemPrompt,
      resumeId: this.sessionId,
      timeoutMs: this.timeoutMs,
      signal,
    });
    if (r.sessionId) this.sessionId = r.sessionId;
    // With --resume, Claude reports the whole conversation's cost so far.
    if (r.costUsd !== undefined) this.totalCostUsd = r.costUsd;
    return r;
  }

  async send(message: string, signal?: AbortSignal): Promise<LeadTurn> {
    const raw = await this.call(message, signal);
    if (!raw.ok) throw new Error(`Lead（Claude）出错：${raw.error ?? '未知错误'}`);

    const data = (raw.structured ?? extractJson(raw.text)) as { reply?: unknown; plan?: unknown } | undefined;
    if (!data || typeof data !== 'object') {
      return { reply: raw.text, plan: null, planErrors: [], raw };
    }
    const reply = typeof data.reply === 'string' ? data.reply : raw.text;
    if (data.plan == null) return { reply, plan: null, planErrors: [], raw };

    const { plan, errors } = normalizePlan(data.plan);
    return { reply, plan, planErrors: errors, raw };
  }

  /** Hand the team's results back to the lead for review and a summary for the user. */
  async review(plan: Plan, run: RunResult, signal?: AbortSignal): Promise<string> {
    const turn = await this.send(reviewPrompt(plan, run.results), signal);
    return turn.reply;
  }
}
