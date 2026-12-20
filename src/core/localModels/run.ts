import type { LocalModelInfo, LocalModelRef, LocalRequestOptions, LocalRunOptions, LocalRunResult } from './types.js';
import { fail, safeError } from './errors.js';
import { requireLocal, str, observed } from './capabilities.js';
import { open, timed } from './http.js';
import { findModel } from './models.js';
import { completion } from './streaming.js';
import { checkSchema, structured } from './structured.js';

function input(prompt: string, opts: LocalRunOptions) {
  if (opts.mode !== 'readonly' || ('workerAccess' in opts && opts.workerAccess !== undefined))
    fail('READONLY_REQUIRED');
  if (('images' in opts && opts.images !== undefined) || ('resumeId' in opts && opts.resumeId !== undefined))
    fail('UNSUPPORTED_CAPABILITY');
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    (opts.systemPrompt !== undefined && typeof opts.systemPrompt !== 'string') ||
    (opts.stream !== undefined && typeof opts.stream !== 'boolean') ||
    (opts.format !== undefined && opts.format !== 'text' && opts.format !== 'json') ||
    (opts.maxTokens !== undefined && (!Number.isSafeInteger(opts.maxTokens) || opts.maxTokens <= 0)) ||
    (opts.temperature !== undefined &&
      (!Number.isFinite(opts.temperature) || opts.temperature < 0 || opts.temperature > 2))
  )
    fail('INVALID_REQUEST');
  if (opts.schema !== undefined) checkSchema(opts.schema);
  // Reconstruct every message. Do not forward project paths, metering tags, incidental
  // metadata, tool results or arbitrary properties of a caller-supplied options object.
  const messages = (opts.history ?? []).map(({ role, content }) => {
    if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string') fail('INVALID_REQUEST');
    return { role, content };
  });
  if (opts.systemPrompt) messages.unshift({ role: 'system', content: opts.systemPrompt });
  messages.push({ role: 'user', content: prompt });
  const tools = opts.tools?.map(({ name, description, parameters }) => {
    if (!str(name) || !/^[-\w]{1,128}$/.test(name) || (description !== undefined && typeof description !== 'string'))
      fail('INVALID_REQUEST');
    checkSchema(parameters);
    return { type: 'function', function: { name, description, parameters } };
  });
  return { messages, tools: tools?.length ? tools : undefined };
}

function requestBody(info: LocalModelInfo, opts: LocalRunOptions, content: ReturnType<typeof input>) {
  requireLocal(info);
  const { capabilities: c } = info;
  const stream = opts.stream ?? c.streaming !== 'unsupported';
  const json = !!opts.schema || opts.format === 'json';
  if (
    (stream && c.streaming === 'unsupported') ||
    (json && c.structuredOutput === 'unsupported') ||
    (content.tools && c.toolCalling === 'unsupported')
  )
    fail('UNSUPPORTED_CAPABILITY');
  const body = { model: info.id, ...content, stream };
  const options = { temperature: opts.temperature };
  if (info.provider === 'ollama') {
    return {
      ...body,
      format: opts.schema ?? (json ? 'json' : undefined),
      options: { ...options, num_predict: opts.maxTokens },
    };
  }
  return {
    ...body,
    ...options,
    max_tokens: opts.maxTokens,
    stream_options: stream ? { include_usage: true } : undefined,
    response_format: opts.schema
      ? { type: 'json_schema', json_schema: { name: 'agent_hub', strict: true, schema: opts.schema } }
      : json
        ? { type: 'json_object' }
        : undefined,
  };
}

// Metadata and inference can return identical HTTP errors. Only the chat
// request counts as a dispatch, even when its response fails or is cancelled.
type LocalResponse = LocalRunResult & { dispatched: boolean };

export async function runLocalModel(
  model: LocalModelRef,
  prompt: string,
  options: LocalRunOptions,
): Promise<LocalResponse> {
  const start = Date.now();
  const { modelId, service } = model;
  const base = { provider: service.provider, modelId, exitCode: null, stdout: '', stderr: '' };
  let usage: LocalRunResult['usage'];
  let dispatched = false;
  try {
    const answer = await timed(service, options, 180000, async (ctx) => {
      const content = input(prompt, options);
      // Never accept a renderer-provided source, availability flag or an earlier
      // listing as authorization to send the prompt.
      const info = await findModel(ctx, modelId);
      const body = requestBody(info, options, content);
      const ollama = info.provider === 'ollama';
      const response = await open(ctx, ollama ? '/api/chat' : '/v1/chat/completions', body, () => {
        dispatched = true;
      });
      const { text, toolCalls, streamed } = await completion(
        response,
        ollama,
        body.stream,
        options,
        ctx.signal,
        (reported) => {
          usage = reported;
        },
      );
      const parsed = options.schema || options.format === 'json' ? structured(text, options.schema) : undefined;
      observed(info, {
        text: !!text,
        streaming: streamed,
        structuredOutput: parsed !== undefined,
        toolCalling: !!toolCalls,
      });
      return { text, toolCalls, usage, structured: parsed };
    });
    return { ...base, ...answer, dispatched, ok: true, tokens: usage?.totalTokens, durationMs: Date.now() - start };
  } catch (e) {
    const error = safeError(e);
    return {
      ...base,
      dispatched,
      ok: false,
      text: '',
      error: error.message,
      errorCode: error.code,
      usage,
      tokens: usage?.totalTokens,
      durationMs: Date.now() - start,
    };
  }
}

// Explicit test only. No project context or conversation is included.
export function testLocalModel(model: LocalModelRef, options: LocalRequestOptions = {}): Promise<LocalResponse> {
  return runLocalModel(model, 'Reply briefly with OK.', {
    mode: 'readonly',
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? 60000,
    maxTokens: 64,
  });
}
