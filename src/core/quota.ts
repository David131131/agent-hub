import { remainingQuota } from './quotaCache.js';
import type { HubConfig } from './config.js';
import { truncate } from './json.js';
import { memberOrder, providerId, type AgentId, type AgentRunResult } from './types.js';

const QUOTA_PATTERNS = [
  /\breached (?:your|the) (?:[a-z0-9-]+ ){0,4}(?:usage |rate |session |weekly |daily )?limit\b/i,
  /\b(?:api\s+error|http|status|error)[\s:=]+(?:429|529)\b|\b529\s+overloaded\b/i,
  /^(?:quota|rate[ _-]?limit|usage[ _-]?limit)$/i,
  /\b(?:quota|rate[ _-]?limit|usage[ _-]?limit)(?: has been| is)?[ _-]?(?:reached|exceeded|exhausted|depleted)\b/i,
  /\brate[ _-]?limited\b/i,
  /\bhit (?:your|the) (?:usage |rate |daily |weekly |5[- ]?hour )?limit\b/i,
  /\bout of (?:usage|credits|quota|tokens)\b/i,
  /\binsufficient[ _-]?(?:quota|credits|balance)\b/i,
  /\bcredit balance (?:is )?too low\b/i,
  /\btoo many requests\b/i,
  /\bresource[ _-]?exhausted\b/i,
  /\bexceeded (?:your|the) (?:current )?(?:quota|limit|allowance)\b/i,
  /\bspending limit\b/i,
  /\bhttp\s*429\b|\bstatus[: ]*429\b|\berror\s*429\b/i,
  /额度(?:已)?(?:用完|耗尽|不足|达上限)/,
  /^接口限流（429）$/,
  /超过(?:了)?(?:速率|用量|额度)?限制/,
  /达到(?:了)?(?:使用|速率|用量)?上限/,
];

/** Structured provider errors take precedence over incidental phrases in output. */
export function isQuotaFailure(result: AgentRunResult) {
  if (result.ok) return false;
  return result.errorKind
    ? result.errorKind === 'rate-limit'
    : isQuotaOrRateLimitError(result.error, result.text, result.stderr);
}

/** Detect whether an agent run failed due to exhausted quota, credits, or rate limits. */
export function isQuotaOrRateLimitError(error?: string, text?: string, stderr?: string): boolean {
  // Prefer a real diagnostic over arbitrary worker text. Warnings on stderr must
  // not mask a structured quota error, or cause a successful response to retry.
  return [error, stderr, ...(!error?.trim() ? [text] : [])].some((source) => {
    if (!source?.trim()) return false;
    return source
      .split(/\r?\n/)
      .some(
        (line) =>
          !/\b(?:disk|storage|filesystem) quota\b/i.test(line) && QUOTA_PATTERNS.some((re) => re.test(line.trim())),
      );
  });
}

/** Pick the next fallback agent that is available and has not already been tried. */
export function pickNextAgent(
  tried: Set<AgentId>,
  config: HubConfig,
  available: Set<AgentId>,
  remaining = remainingQuota(config),
): AgentId | undefined {
  const attempted = new Set([...tried].map(providerId));
  const order = memberOrder(config.fallbackOrder, config.enabledAgents);
  return [...order, ...available].find(
    (id) =>
      config.enabledAgents.includes(id) &&
      available.has(id) &&
      !attempted.has(providerId(id)) &&
      (remaining[providerId(id)] ?? remaining[id]) !== 0,
  );
}

/**
 * Wrap a task prompt with context from the agent that ran out of quota mid-task,
 * instructing the incoming agent to inspect existing changes first before continuing.
 */
export function workerHandoffPrompt(opts: {
  originalPrompt: string;
  previousAgent: AgentId;
  reason: string;
  partialOutput: string;
  partialFiles: string[];
}): string {
  const files = opts.partialFiles.length
    ? opts.partialFiles
        .slice(0, 24)
        .map((f) => `- ${f}`)
        .join('\n')
    : '（暂未检测到新改动文件，请先检查目录现状）';
  const snippet = opts.partialOutput.trim()
    ? truncate(opts.partialOutput.trim().slice(-3_500), 3_500)
    : '（没有截获到文字输出）';

  return `# 紧急任务交接（${opts.previousAgent} → 你）
上一位负责该任务的 agent **${opts.previousAgent}** 在执行途中因 **${truncate(opts.reason, 200)}** 无法继续。
你正在**同一个工作目录**里接手它的工作——它之前改动的文件都已经在这里了。

## 请务必先做这件事
1. 先查看当前目录里已经创建/修改的文件和 git 状态，理解 ${opts.previousAgent} 已经完成了哪些部分；
2. **不要推翻重做已经正确的改动**，直接在现有成果基础上补完剩余工作并核对完成标准。

## ${opts.previousAgent} 已改动的文件
${files}

## ${opts.previousAgent} 中断前的部分输出
${snippet}

---

# 原始任务说明
${opts.originalPrompt}`;
}

/**
 * Build a portable transcript handoff prompt when a Lead (e.g. Claude) runs out of quota
 * and another agent (e.g. Codex or Gemini) takes over the conversation, planning, or synthesis.
 */
export function leadHandoffPrompt(opts: {
  previousAgent: AgentId;
  reason: string;
  history: { role: 'user' | 'assistant'; agent?: AgentId; text: string }[];
  latestMessage: string;
  compact?: boolean;
  economy?: boolean;
}): string {
  const windowSize = opts.economy ? 4 : opts.compact ? 8 : 16;
  const older = opts.economy
    ? opts.history
        .slice(0, -windowSize)
        .filter((m) => m.role === 'user')
        .slice(-3)
        .map((m) => truncate(m.text, 110))
    : [];
  const transcript = opts.history.length
    ? opts.history
        .slice(-windowSize)
        .map(
          (m) =>
            `### ${m.role === 'user' ? '用户' : (m.agent ?? opts.previousAgent)}\n${truncate(m.text, opts.economy ? 480 : opts.compact ? 750 : 1_800)}`,
        )
        .join('\n\n')
    : '（无更早对话）';

  if (opts.history.length === 1 && opts.history[0].role === 'user' && opts.reason === '继续之前的会话')
    return ['上一条需求（仅供参考，不代表已经执行）',transcript,'用户本次请求',opts.latestMessage].join('\n\n');
  return `你现在接手成为 Agent Hub 的项目负责人（Lead）。
上一位负责人 **${opts.previousAgent}** 因 **${truncate(opts.reason, 180)}** 暂时无法继续。

请先完整阅读下面之前的对话记录（如有需要也可以只读查看当前项目文件），无缝继续帮用户推进：
- 不要让用户重复之前说过的话；
- 保持 JSON 回复格式：{"reply": "...", "plan": null 或 计划}。

## 之前的对话记录
${older.length ? '更早需求摘录（仅供参考）\n' + older.join('\n') + '\n' : ''}${transcript}

## 当前需要你继续处理的消息
${opts.latestMessage}`;
}
