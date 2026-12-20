import type { IncomingMessage } from 'node:http';
import { chunks, object, parse, readJson } from './http.js';
import { fail } from './errors.js';
import { remote, row, str, type Row } from './capabilities.js';
import { usageOf } from './usage.js';
import type { LocalRunOptions, LocalTokenUsage, LocalToolCall } from './types.js';

async function* lines(response: IncomingMessage) {
  let pending = '';
  for await (const text of chunks(response)) {
    pending += text;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      yield pending.slice(0, end).replace(/\r$/, '');
      pending = pending.slice(end + 1);
    }
    if (pending.length > 2_000_000) fail('INVALID_RESPONSE');
  }
  if (pending) yield pending.replace(/\r$/, '');
}

async function* events(response: IncomingMessage, ollama: boolean, stream: boolean) {
  if (!stream || (!ollama && response.headers['content-type']?.includes('application/json'))) {
    yield { data: await readJson(response), delta: false };
    return;
  }
  let fields: string[] = [];
  for await (const line of lines(response)) {
    if (ollama) {
      if (!line.trim()) continue;
      const data = parse(line);
      yield { data, delta: true };
      if (data.done === true) return;
    } else if (line.startsWith('data:')) {
      fields.push(line.slice(5).trimStart());
    } else if (!line && fields.length) {
      const value = fields.join('\n');
      fields = [];
      if (value.trim() === '[DONE]') return;
      yield { data: parse(value), delta: true };
    } else if (line.startsWith('event:') && line.slice(6).trim() === 'error') {
      fail('HTTP_ERROR');
    } else if (line.startsWith('{')) {
      // Some compatible servers ignore stream and return one JSON response.
      yield { data: parse(line), delta: false };
      return;
    }
  }
  if (!ollama && fields.join('').trim() === '[DONE]') return;
  fail('STREAM_INTERRUPTED');
}

// OpenAI splits the function name and JSON argument string across indexed deltas.
// Never emit arguments, internal reasoning, raw JSON, or model-supplied commands to progress.
class Calls {
  private parts = new Map<number, { id?: string; name: string; args: string | Row }>();
  push(raw: unknown, ollama: boolean) {
    if (raw === undefined || raw === null) return;
    if (!Array.isArray(raw)) fail('INVALID_RESPONSE');
    for (const [i, entry] of raw.entries()) {
      const call = object(entry);
      const fn = object(call.function);
      const key = ollama ? this.parts.size : (call.index ?? i);
      if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0 || key >= 128) fail('INVALID_RESPONSE');
      const part = this.parts.get(key) ?? { name: '', args: '' };
      if (call.id !== undefined) part.id = str(call.id);
      if (typeof fn.name === 'string') part.name += fn.name;
      if (typeof fn.arguments === 'string' && typeof part.args === 'string') part.args += fn.arguments;
      else if (fn.arguments !== undefined) part.args = object(fn.arguments);
      this.parts.set(key, part);
    }
  }
  finish(): LocalToolCall[] | undefined {
    if (!this.parts.size) return;
    return [...this.parts]
      .sort(([a], [b]) => a - b)
      .map(([, part]) => ({
        id: part.id,
        name: str(part.name) ?? fail('INVALID_RESPONSE'),
        arguments: typeof part.args === 'string' ? parse(part.args) : part.args,
      }));
  }
}

export async function completion(
  response: IncomingMessage,
  ollama: boolean,
  stream: boolean,
  opts: LocalRunOptions,
  signal: AbortSignal,
  onUsage: (usage: LocalTokenUsage) => void,
) {
  const parts: string[] = [];
  const calls = new Calls();
  let streamed = false;
  let received = false;
  let ended = false;
  for await (const { data, delta } of events(response, ollama, stream)) {
    signal.throwIfAborted();
    if (data.error) fail('HTTP_ERROR');
    if (remote(data)) fail('REMOTE_MODEL_BLOCKED');
    const usage = usageOf(ollama ? data : row(data.usage), ollama);
    if (usage) onUsage(usage);
    if (delta && (!ollama || data.done === false)) streamed = true;
    let msg: Row;
    if (ollama) {
      if (data.done_reason === 'length') fail('STREAM_INTERRUPTED');
      ended = data.done === true;
      if (ended && data.message === undefined && received) continue;
      msg = object(data.message);
    } else {
      if (!Array.isArray(data.choices)) fail('INVALID_RESPONSE');
      if (!data.choices.length && data.usage) continue;
      const choice = object(data.choices[0]);
      if (choice.finish_reason === 'length' || choice.finish_reason === 'content_filter') fail('STREAM_INTERRUPTED');
      msg = object(delta ? choice.delta : choice.message);
    }
    if (msg.content != null && typeof msg.content !== 'string') fail('INVALID_RESPONSE');
    calls.push(msg.tool_calls, ollama);
    received = true;
    if (typeof msg.content === 'string' && msg.content) {
      parts.push(msg.content);
      opts.onOutput?.(msg.content, 'stdout');
      signal.throwIfAborted();
    }
  }
  const toolCalls = calls.finish();
  if (!received || (!parts.length && !toolCalls)) fail('INVALID_RESPONSE');
  if (ollama && !ended) fail('STREAM_INTERRUPTED');
  return { text: parts.join(''), toolCalls, streamed };
}
