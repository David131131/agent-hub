import { isDeepStrictEqual } from 'node:util';
import { checkSchema, structured } from '../localModels/structured.js';
import { normalizePlan } from '../plan.js';
import type { AgentRunOptions } from '../types.js';
import { usageReportFor, type UsageReport } from './usage.js';

type Frame = Record<string, unknown>;
function object(value: unknown): value is Frame {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function planning(opts: AgentRunOptions) {
  const properties = opts.schema?.properties;
  return (
    opts.mode === 'readonly' &&
    object(properties) &&
    Object.hasOwn(properties, 'reply') &&
    Object.hasOwn(properties, 'plan')
  );
}

export const planningHint = [
  '本轮仅做非交互式只读规划。优先依据已提供的项目说明和 README 直接返回符合指定 JSON 结构的最终答复。',
  '把用户要求的运行测试、命令、修改和验证写进后续执行任务。本轮不要启动终端、写计划文件或请求工具审批。',
  '确实缺少信息时仅用无需审批的内置只读工具查看必要文件或附件。仍无法判断时，在 reply 提问并令 plan 为 null。',
].join('');

// Parse whole top-level envelopes only. A tool can print arbitrary JSON,
// including a plan, a session ID or convincing usage counters.
function frames(stdout: string) {
  const text = stdout.trim();
  try {
    const v: unknown = JSON.parse(text);
    return { items: object(v) ? [v] : [], broken: !object(v) };
  } catch {
    /* A banner or several newline-delimited events may precede the result. */
  }
  const items: Frame[] = [];
  let broken = false;
  for (const line of text.split('\n')) {
    const value = line.trim();
    if (!value.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(value);
      if (object(parsed)) items.push(parsed);
    } catch {
      broken = true;
      break;
    }
  }
  return { items, broken };
}

function usage(frame: Frame, resumed: boolean): UsageReport {
  const u = frame.usage;
  if (object(u)) {
    // agy 1.6.4 reports cache reads and thinking separately. They may
    // overlap other counts. Never add to or subtract from the reported total.
    const report = usageReportFor(
      {
        ...u,
        cacheReadInputTokens: u.cacheReadInputTokens ?? u.cache_read_tokens,
        reasoningTokens: u.reasoningTokens ?? u.thinking_tokens,
      },
      'gemini',
      resumed ? 'unknown' : 'turn',
    );
    if (report.tokenUsage) return report;
  }
  return usageReportFor(frame.usageMetadata, 'gemini', 'request');
}

function checked(raw: unknown, schema: Frame, lead: boolean) {
  try {
    if (raw == null) return;
    const text = typeof raw === 'string' ? raw.trim() : JSON.stringify(raw);
    const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n\s*```$/i.exec(text);
    checkSchema(schema);
    const data = structured(fenced?.[1] ?? text, schema);
    if (lead) {
      if (!object(data) || typeof data.reply !== 'string' || !data.reply.trim()) return;
      if (data.plan !== null) {
        const { plan } = normalizePlan(data.plan);
        if (
          !plan ||
          !plan.goal.trim() ||
          plan.tasks.some((t) => !t.title.trim() || !t.instructions.trim() || !t.acceptance?.trim())
        )
          return;
      }
    }
    return data;
  } catch {
    return;
  }
}

function sessionId(id: unknown) {
  return typeof id === 'string' &&
    /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) &&
    !/^(last|latest|current|new|all|continue|resume)$/i.test(id)
    ? id
    : undefined;
}

export function parseAntigravity(stdout: string, opts: AgentRunOptions) {
  const { items, broken } = frames(stdout);
  let report: UsageReport = {};
  let final: Frame | undefined;
  let id: string | undefined;
  let invalid = broken,
    denied = false,
    failed = false;
  let error: string | undefined;
  for (const f of items) {
    if (f.type !== undefined && f.type !== 'result' && f.type !== 'error' && f.type !== 'usage') continue;
    const billed = usage(f, !!opts.resumeId);
    if (billed.tokenUsage) report = billed;
    if (f.conversation_id != null) {
      const current = sessionId(f.conversation_id);
      if (!current || (id && id !== current)) invalid = true;
      else id = current;
    }
    if (f.denied_actions != null && (!Array.isArray(f.denied_actions) || f.denied_actions.length)) denied = true;
    if (
      f.type === 'error' ||
      f.is_error === true ||
      f.error ||
      (f.status != null && (typeof f.status !== 'string' || !/^success$/i.test(f.status)))
    ) {
      failed = true;
      const detail = object(f.error) ? f.error.message : f.error;
      if (typeof detail === 'string' && detail.trim()) error = detail;
    }
    if (f.type === 'usage') continue;
    if (!('response' in f || 'structured_output' in f || f.type === 'result')) continue;
    if (final && !isDeepStrictEqual(f, final)) invalid = true;
    final = f;
  }
  const meta = { ...report, denied, failed, error };
  if (!final || invalid || (opts.resumeId && opts.resumeId !== id)) return { ...meta, invalid: true } as const;
  const raw = final.response ?? (final.type === 'result' ? final.result : undefined);
  const text = typeof raw === 'string' ? raw : '';
  let data = final.structured_output;
  if (opts.schema) {
    const lead = planning(opts);
    const a = checked(data, opts.schema, lead);
    const b = checked(raw, opts.schema, lead);
    if (a !== undefined && b !== undefined && !isDeepStrictEqual(a, b)) return { ...meta, invalid: true } as const;
    data = a ?? b;
  }
  const empty = opts.schema ? data === undefined : !text.trim() && !object(data);
  return { ...meta, invalid: empty, sessionId: id, text, structured: data };
}
