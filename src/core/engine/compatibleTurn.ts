import { z } from 'zod';
import { failedText } from '../adapters/text.js';
import { usageReportFor, type UsageReport } from '../adapters/usage.js';
import { apiCredentials } from '../connections.js';
import type { ToolCall, TurnRequest, TurnResult } from './protocol.js';

const maxBytes = 4_000_000;
const maxArguments = 32 * 1024;
const maxCalls = 8;
const toolName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const callId = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const wireCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: toolName, arguments: z.string() }),
});
// Check array sizes before validating entries, including on untrusted oversized batches.
const envelope = z.object({
  error: z.null().optional(),
  choices: z.custom<[unknown]>(v => Array.isArray(v) && v.length === 1),
});
const choice = z.object({
  finish_reason: z.enum(['stop', 'tool_calls']),
  message: z.object({
    role: z.literal('assistant').optional(),
    content: z.string().nullish(),
    function_call: z.null().optional(),
    refusal: z.null().optional(),
    tool_calls: z.custom<unknown[]>(v => Array.isArray(v) && v.length <= maxCalls).nullish(),
  }),
});

// Only transport JSON objects. The engine independently checks each tool's schema and permissions.
function jsonValue(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return true;
  if (Array.isArray(value)) return value.every(v => jsonValue(v, depth + 1));
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.entries(value).every(([key, v]) =>
    !['__proto__', 'prototype', 'constructor'].includes(key) && jsonValue(v, depth + 1));
}

function checkCall(call: ToolCall, names: Set<string>, ids: Set<string>) {
  const args = call.arguments;
  if (!names.has(call.name) || ids.has(callId.parse(call.id))) throw Error();
  if (!args || typeof args !== 'object' || Array.isArray(args) || !jsonValue(args)) throw Error();
  ids.add(call.id);
  const encoded = JSON.stringify(args);
  if (Buffer.byteLength(encoded) > maxArguments) throw Error();
  return encoded;
}

function encode(model: string, request: TurnRequest) {
  if (!model || model !== model.trim() || model.length > 200 || /[\u0000-\u001f\u007f]/.test(model)) throw Error();
  const names = new Set<string>();
  const ids = new Set<string>();
  const tools = request.tools.map(({ name, description, parameters }) => {
    if (names.has(toolName.parse(name)) || typeof description !== 'string' || parameters.type !== 'object') throw Error();
    names.add(name);
    return { type: 'function', function: { name, description, parameters } };
  });
  // A tool result can satisfy exactly one outstanding call, including in parallel batches.
  const pending = new Map<string, string>();
  const messages = request.messages.map(message => {
    const { role, content } = message;
    if (typeof content !== 'string') throw Error();
    if (message.role === 'tool') {
      if (pending.get(message.id) !== message.name || !pending.delete(message.id)) throw Error();
      return { role, content, tool_call_id: message.id };
    }
    if (pending.size) throw Error();
    if (message.role === 'system' || message.role === 'user') return { role, content };
    if (message.role !== 'assistant' || !Array.isArray(message.calls) || message.calls.length > maxCalls) throw Error();
    if (!message.calls.length) return { role, content };
    const tool_calls = message.calls.map(call => {
      const args = checkCall(call, names, ids);
      pending.set(call.id, call.name);
      return { id: call.id, type: 'function', function: { name: call.name, arguments: args } };
    });
    return { role, content: content || null, tool_calls };
  });
  if (!messages.length || pending.size) throw Error();
  const body = JSON.stringify({ model, stream: false, messages, tools: tools.length ? tools : undefined });
  if (Buffer.byteLength(body) > maxBytes) throw Error();
  return { body, names, ids };
}

function decode(data: unknown, names: Set<string>, ids: Set<string>) {
  const { finish_reason, message } = choice.parse(envelope.parse(data).choices[0]);
  const text = message.content ?? '';
  const raw = message.tool_calls ?? [];
  if (finish_reason === 'stop') {
    if (raw.length || !text.trim()) throw Error();
    return { text };
  }
  if (!raw.length) throw Error();
  const calls = raw.map(item => {
    const { id, function: fn } = wireCall.parse(item);
    if (Buffer.byteLength(fn.arguments) > maxArguments) throw Error();
    const call: ToolCall = { id, name: fn.name, arguments: JSON.parse(fn.arguments) };
    checkCall(call, names, ids);
    return call;
  });
  return { text, calls };
}

async function readReply(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw Error();
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

/** One non-streaming turn. No tool execution, automatic retries or provider fallback. */
export async function compatibleToolTurn(model: string, endpoint: string, request: TurnRequest): Promise<TurnResult> {
  const start = Date.now();
  let dispatched = false;
  let usage: UsageReport = {};
  let deadline: AbortSignal | undefined;
  const fail = (error: string, errorKind: TurnResult['errorKind'] = 'service'): TurnResult =>
    ({ ...failedText(error, start), errorKind, dispatched, ...usage });

  if (request.signal.aborted) return fail('已取消');
  let config;
  try {
    config = apiCredentials('compatible');
  } catch {
    return fail('无法验证自定义 API 连接，请重新配置。', 'auth');
  }
  // Pin the full canonical HTTPS base including the port and path on every turn.
  if (!config || config.provider !== undefined || config.url !== endpoint ||
      !endpoint.startsWith('https://') || /[?#]/.test(endpoint))
    return fail('自定义 API 地址未配置或已变更，请重新确认。', 'auth');

  let failure = '模型请求或工具调用历史无效。';
  try {
    if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 2147483647) throw Error();
    const { body, names, ids } = encode(model, request);
    deadline = AbortSignal.timeout(request.timeoutMs);
    const signal = AbortSignal.any([request.signal, deadline]);
    signal.throwIfAborted();
    failure = '连接自定义 API 失败，请检查服务地址与网络。';
    dispatched = true;
    const response = await fetch(config.url + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key },
      body,
    });
    failure = '模型回复不完整或工具调用格式无效。';
    const data = await readReply(response, signal).catch(() => undefined);
    usage = usageReportFor((data as { usage?: unknown } | undefined)?.usage, 'compatible', 'request');
    signal.throwIfAborted();
    if (response.redirected) return fail('已拒绝自定义 API 重定向。');
    if (!response.ok) {
      if (response.status === 429) return fail('接口限流（429）', 'rate-limit');
      if ([401, 403].includes(response.status)) return fail('接口授权失败，请检查密钥。', 'auth');
      return fail('接口请求失败（HTTP ' + response.status + '）');
    }
    const result = decode(data, names, ids);
    return { ok: true, ...result, dispatched, ...usage, stdout: '', stderr: '', exitCode: null, durationMs: Date.now() - start };
  } catch {
    return fail(request.signal.aborted ? '已取消' : deadline?.aborted ? '模型接口请求超时。' : failure);
  }
}
