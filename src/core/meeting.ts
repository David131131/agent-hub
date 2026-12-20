import type { AdapterMap } from './adapters/index.js';
import type { LeadSession, LeadTurn } from './lead.js';
import { meetingPrompt, meetingSynthesisPrompt, readProjectContext } from './prompts.js';
import { isQuotaOrRateLimitError } from './quota.js';
import type { AgentId, Plan } from './types.js';

export interface MeetingEntry {
  agent: AgentId;
  role: string;
  status: 'ok' | 'failed' | 'skipped';
  message: string;
  durationMs: number;
  error?: string;
}

export interface MeetingResult {
  goal: string;
  proposalSummary: string;
  entries: MeetingEntry[];
  summary: string;
  plan: Plan | null;
  planErrors: string[];
  totalCostUsd?: number;
}

export type MeetingEvent =
  | { type: 'meeting-start'; goal: string; participants: AgentId[]; proposal: string }
  | { type: 'meeting-speaker-start'; agent: AgentId; role: string }
  | { type: 'meeting-speaker-done'; entry: MeetingEntry }
  | { type: 'meeting-synthesizing' }
  | { type: 'meeting-done'; result: MeetingResult };

const ROLE_LABELS: Record<AgentId, string> = {
  claude: ' 前端 / 设计与统筹',
  codex: '后端 / 架构与测试',
  gemini: '全栈实现 / 数据调研与总结',
};

export interface RunMeetingOptions {
  goal: string;
  initialTurn: LeadTurn;
  leadAgent: AgentId;
  enabled?: AgentId[];
  compact?: boolean;
  lead: LeadSession;
  cwd: string;
  adapters: AdapterMap;
  available: Set<AgentId>;
  timeoutMs?: number;
  onEvent?: (event: MeetingEvent) => void;
  signal?: AbortSignal;
}

/**
 * Run a read-only kickoff roundtable: after Claude drafts an initial proposal, every other
 * available agent reviews ownership, technical approach, risks and contracts in parallel;
 * Claude then synthesizes their feedback into the final executable plan.
 */
export async function runKickoffMeeting(opts: RunMeetingOptions): Promise<{ turn: LeadTurn; meeting: MeetingResult }> {
  const { goal, initialTurn, leadAgent, lead, cwd, adapters, available, signal } = opts;
  const emit = (e: MeetingEvent) => opts.onEvent?.(e);
  const draftPlan = initialTurn.plan!;
  const projectContext = readProjectContext(cwd, opts.compact ? 1800 : undefined);
  const timeoutMs = opts.timeoutMs ?? 3 * 60_000;

  const peers = (['claude', 'codex', 'gemini'] as AgentId[]).filter((id) => id !== leadAgent && available.has(id));
  const participants: AgentId[] = [leadAgent, ...peers];

  emit({ type: 'meeting-start', goal, participants, proposal: initialTurn.reply });

  const leadEntry: MeetingEntry = {
    agent: leadAgent,
    role: 'Lead · ' + ROLE_LABELS[leadAgent],
    status: 'ok',
    message: initialTurn.reply,
    durationMs: initialTurn.raw.durationMs,
  };
  emit({ type: 'meeting-speaker-done', entry: leadEntry });

  const peerEntries = await Promise.all(
    peers.map(async (agent): Promise<MeetingEntry> => {
      const role = ROLE_LABELS[agent];
      if (signal?.aborted) {
        const entry: MeetingEntry = { agent, role, status: 'skipped', message: '', durationMs: 0, error: '已取消' };
        emit({ type: 'meeting-speaker-done', entry });
        return entry;
      }
      emit({ type: 'meeting-speaker-start', agent, role });
      const prompt = meetingPrompt({
        goal,
        agent,
        role,
        proposal: initialTurn.reply,
        draftPlan,
        projectContext,
      });
      const r = await adapters[agent].run(prompt, {
        cwd,
        mode: 'readonly',
        timeoutMs,
        signal,
      });
      const entry: MeetingEntry = r.ok
        ? {
            agent,
            role,
            status: 'ok',
            message: r.text.trim() || '无补充意见，同意按草案推进。',
            durationMs: r.durationMs,
          }
        : {
            agent,
            role,
            status: 'failed',
            message: '',
            durationMs: r.durationMs,
            error: isQuotaOrRateLimitError(r.error, r.text, r.stderr) ? `额度不足或受限：${r.error ?? ''}` : r.error ?? '发言失败',
          };
      emit({ type: 'meeting-speaker-done', entry });
      return entry;
    }),
  );

  // Include unavailable agents as skipped so the user can see the full team roster clearly.
  const skippedEntries: MeetingEntry[] = (['claude', 'codex', 'gemini'] as AgentId[])
    .filter((id) => id !== leadAgent && !available.has(id) && (!opts.enabled || opts.enabled.includes(id)))
    .map((agent) => ({
      agent,
      role: ROLE_LABELS[agent],
      status: 'skipped',
      message: '',
      durationMs: 0,
      error: '未安装或未登录，跳过参会',
    }));

  const entries = [leadEntry, ...peerEntries, ...skippedEntries];

  if (signal?.aborted || !peerEntries.some((e) => e.status === 'ok')) {
    const meeting: MeetingResult = {
      goal,
      proposalSummary: initialTurn.reply,
      entries,
      summary: signal?.aborted ? '讨论已取消，保留初步方案。' : '其他成员暂未能发言，沿用 Lead 初步方案。',
      plan: draftPlan,
      planErrors: [],
      totalCostUsd: lead.totalCostUsd,
    };
    emit({ type: 'meeting-done', result: meeting });
    return { turn: initialTurn, meeting };
  }

  emit({ type: 'meeting-synthesizing' });
  let finalTurn: LeadTurn;
  try {
    const synthesized = await lead.send(
      meetingSynthesisPrompt({ goal, draftPlan, entries: peerEntries }),
      signal,
    );
    // Keep the original valid plan if the synthesis somehow produced an invalid or empty plan.
    if (synthesized.plan && !synthesized.planErrors.length) {
      finalTurn = synthesized;
    } else {
      finalTurn = {
        ...synthesized,
        plan: draftPlan,
        planErrors: [],
      };
    }
  } catch (e) {
    finalTurn = {
      ...initialTurn,
      reply: `${initialTurn.reply}\n\n（会议汇总失败，保留初步方案：${(e as Error).message}）`,
    };
  }

  const meeting: MeetingResult = {
    goal,
    proposalSummary: initialTurn.reply,
    entries,
    summary: finalTurn.reply,
    plan: finalTurn.plan,
    planErrors: finalTurn.planErrors,
    totalCostUsd: lead.totalCostUsd,
  };
  emit({ type: 'meeting-done', result: meeting });
  return { turn: finalTurn, meeting };
}
