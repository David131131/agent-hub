import { randomUUID } from 'node:crypto';
import type { ToolCall, ToolMessage, TurnRequest } from '../engine/protocol.js';
import { row, str, type Row } from './capabilities.js';
import { fail } from './errors.js';
import { checkSchema, structured } from './structured.js';
import type { LocalProviderId, LocalToolCall } from './types.js';

export const maxCalls = 8;
export const maxArgumentBytes = 32 * 1024;
type Invalid = 'INVALID_REQUEST' | 'INVALID_RESPONSE';

// Snapshot JSON before awaiting model discovery. Reject values that JSON would
// silently discard or convert, and validate the actual object sent on the wire.
function snapshot(value: unknown, code: Invalid, schema?: Row): Row {
  if (row(value) !== value) fail(code);
  try {
    const json = JSON.stringify(value, (_, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) fail(code);
      if (['undefined', 'function', 'symbol'].includes(typeof v)) fail(code);
      return v;
    });
    if (schema && Buffer.byteLength(json) > maxArgumentBytes) fail(code);
    const copy = schema ? structured(json, schema) : JSON.parse(json);
    if (row(copy) !== copy) fail(code);
    return copy;
  } catch {
    fail(code);
  }
}

export function toolInput(provider: LocalProviderId, request: TurnRequest) {
  const ollama = provider === 'ollama';
  if (
    !request.signal ||
    !Number.isSafeInteger(request.timeoutMs) ||
    !Array.isArray(request.messages) ||
    !Array.isArray(request.tools) ||
    request.tools.length > maxCalls
  )
    fail('INVALID_REQUEST');
  const definitions = new Map<string, Row>();
  const tools = request.tools.map((tool) => {
    if (!tool) fail('INVALID_REQUEST');
    const { name, description, parameters } = tool;
    if (!str(name) || !/^[-\w]{1,128}$/.test(name) || typeof description !== 'string' || definitions.has(name))
      fail('INVALID_REQUEST');
    const schema = snapshot(parameters, 'INVALID_REQUEST');
    checkSchema(schema);
    definitions.set(name, schema);
    return { type: 'function', function: { name, description, parameters: schema } };
  });

  const seen = new Set<string>();
  function checked(call: LocalToolCall, code: Invalid): ToolCall {
    if (!call) fail(code);
    const { name, id } = call;
    const schema = definitions.get(name);
    if (!schema || !id || !str(id) || !/^[\w.:-]{1,128}$/.test(id) || seen.has(id)) fail(code);
    seen.add(id);
    return { id, name, arguments: snapshot(call.arguments, code, schema) };
  }

  // Only a complete group of assistant calls followed by the corresponding
  // results can become history. Never replay arbitrary provider fields.
  const pending = new Map<string, string>();
  let user = false;
  const messages = request.messages.map((message: ToolMessage) => {
    if (!message) fail('INVALID_REQUEST');
    const { role, content } = message;
    if (typeof content !== 'string') fail('INVALID_REQUEST');
    if (role === 'tool') {
      const { id, name } = message;
      if (!pending.has(id) || pending.get(id) !== name) fail('INVALID_REQUEST');
      pending.delete(id);
      return ollama ? { role, content, tool_name: name, tool_call_id: id } : { role, content, tool_call_id: id };
    }
    if (pending.size) fail('INVALID_REQUEST');
    if (role === 'assistant') {
      if (!Array.isArray(message.calls) || message.calls.length > maxCalls) fail('INVALID_REQUEST');
      const tool_calls = message.calls.map((call) => {
        const { id, name, arguments: args } = checked(call, 'INVALID_REQUEST');
        pending.set(id, name);
        const fn = { name, arguments: ollama ? args : JSON.stringify(args) };
        return ollama ? { id, function: fn } : { id, type: 'function', function: fn };
      });
      return { role, content, tool_calls: tool_calls.length ? tool_calls : undefined };
    }
    if (role !== 'system' && role !== 'user') fail('INVALID_REQUEST');
    if (role === 'user' && content.trim()) user = true;
    return { role, content };
  });
  if (!user || pending.size) fail('INVALID_REQUEST');

  function resolveCalls(calls: LocalToolCall[] = []): ToolCall[] {
    // Ollama can omit call IDs. Generate one once, for the Hub to echo with
    // the corresponding result. OpenAI-compatible responses must supply it.
    return calls.map((call) =>
      checked(ollama && call.id === undefined ? { ...call, id: randomUUID() } : call, 'INVALID_RESPONSE'),
    );
  }
  return { messages, tools: tools.length ? tools : undefined, resolveCalls };
}
