import { isDeepStrictEqual } from 'node:util';
import { agyImagePacket } from '../nativeMedia/agy.js';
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
  '本轮是非交互式只读对话。优先依据已提供的项目说明、README 和已有证据直接回答或规划。最终答复须符合指定 JSON 结构。',
  '需要动手时，把修改、命令和验证写入后续执行任务。本轮不要启动终端、写计划文件或请求工具审批。',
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
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^(?:warn(?:ing)?|info|debug)\b/i.test(line)) continue;
    if (!line.startsWith('{')) return { items, broken: true };
    try {
      // Also accept a pretty-printed last envelope after a diagnostic line.
      const last = !line.endsWith('}');
      const parsed: unknown = JSON.parse(last ? lines.slice(i).join('\n') : line);
      if (!object(parsed)) return { items, broken: true };
      items.push(parsed);
      if (last) break;
    } catch {
      return { items, broken: true };
    }
  }
  return { items, broken: false };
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
    // Allow a single explicit JSON fence. Never salvage a balanced inner
    // object from truncated text, an example with a second object, or a log.
    const fenced = /^[^{}`\[\]]*```(?:json)?[ \t]*\r?\n([\s\S]*)\n[ \t]*```[^{}`\[\]]*$/i.exec(text);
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

export function sessionId(id: unknown) {
  return typeof id === 'string' &&
    /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) &&
    !/^(last|latest|current|new|all|continue|resume)$/i.test(id)
    ? id
    : undefined;
}

function equivalent(first: unknown, second: unknown) {
  try {
    return isDeepStrictEqual(first, second);
  } catch {
    return false;
  }
}

function failure(frame: Frame) {
  const reason = frame.finished_reason ?? frame.finish_reason;
  const termination = typeof reason === 'string' ? reason : '';
  if (
    frame.type === 'error' ||
    frame.is_error === true ||
    frame.error ||
    (frame.status != null && (typeof frame.status !== 'string' || !/^success$/i.test(frame.status))) ||
    (frame.type === 'result' && typeof frame.subtype === 'string' && /^error/i.test(frame.subtype)) ||
    /^(?:cancelled|canceled|interrupted|aborted|timeout|max_tokens|length|error|safety|content_filter)$/i.test(
      termination,
    )
  ) {
    if (object(frame.error)) {
      const { code, message, status } = frame.error;
      return [code, status, message].filter((x) => typeof x === 'string' || typeof x === 'number').join(' ') || 'ERROR';
    }
    return (
      [frame.error, frame.finished_reason, frame.finish_reason, frame.status].find(
        (x): x is string => typeof x === 'string' && !!x.trim(),
      ) ?? 'ERROR'
    );
  }
}

export function parseAntigravity(stdout: string, opts: AgentRunOptions) {
  const { items, broken } = frames(stdout);
  let report: UsageReport = {};
  let final: Frame | undefined;
  let invalid = broken,
    denied = false;
  let error: string | undefined;
  let id: string | undefined;
  for (const frame of items) {
    const f = opts.isolatedMedia ? agyImagePacket(frame) : frame;
    if (!f) continue;
    if (f.type !== undefined && f.type !== 'result' && f.type !== 'error' && f.type !== 'usage') continue;
    // A terminal report can repeat. Never sum reports or take an ID from
    // a usage packet on behalf of an answer that did not provide its own.
    const billed = usage(f, !!opts.resumeId);
    if (billed.tokenUsage) report = billed;
    if (f.conversation_id != null) {
      const current = sessionId(f.conversation_id);
      if (!current || (id && id !== current)) invalid = true;
      else id = current;
    }
    if (f.denied_actions != null && (!Array.isArray(f.denied_actions) || f.denied_actions.length)) denied = true;
    error ??= failure(f);
    if (f.type === 'usage') continue;
    if (!('response' in f || 'structured_output' in f || f.type === 'result')) continue;
    if (final && !equivalent(f, final)) invalid = true;
    final = f;
  }
  const meta = { ...report, denied, error };
  const bad = (problem: string) => ({ ...meta, problem, text: '', structured: undefined, sessionId: undefined });
  const received = sessionId(final?.conversation_id);
  if (error || !final || invalid) return bad('原生客户端没有返回可核对的完整结果。');
  if (opts.resumeId && opts.resumeId !== received) return bad('原生会话回执不匹配，已停止续接。');

  const raw = final.response ?? (final.type === 'result' ? final.result : undefined);
  const text = typeof raw === 'string' ? raw : '';
  let data = final.structured_output;
  if (opts.schema) {
    const lead = planning(opts);
    const a = checked(data, opts.schema, lead);
    const b = checked(raw, opts.schema, lead);
    if (a !== undefined && b !== undefined && !equivalent(a, b)) return bad('原生客户端的两份答复不一致。');
    data = a ?? b;
    if (data === undefined)
      return bad(raw || final.structured_output ? '答复不符合本轮要求的结构或任务约束。' : '原生客户端未返回答复。');
  } else if (!text.trim() && !object(data)) return bad('原生客户端未返回答复。');
  return { ...meta, problem: undefined, sessionId: received, text, structured: data };
}
