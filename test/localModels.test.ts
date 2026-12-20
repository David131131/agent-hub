import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import {
  detectLocalService,
  listLocalModels,
  testLocalModel,
  runLocalModel,
  getLocalModelCapabilities,
  type LocalProviderId,
  type LocalRunOptions,
  type LocalServiceConfig,
} from '../src/core/localModels/index.js';
import { endpoint } from '../src/core/localModels/http.js';

const { probe } = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return {
    ...original,
    execFile: Object.assign(
      () => {
        throw Error('No CLI in tests');
      },
      { [promisify.custom]: probe },
    ),
  };
});
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  probe.mockReset();
  vi.unstubAllEnvs();
});

const id = 'example:latest';
const opts = { mode: 'readonly' } as const;
const tag = {
  name: id,
  digest: 'a'.repeat(64),
  size: 1234567,
  details: { format: 'gguf', parameter_size: '8B', quantization_level: 'Q4_K_M' },
};
const meta = {
  model_info: { 'general.architecture': 'demo', 'demo.context_length': 32768 },
  capabilities: ['completion', 'vision', 'tools'],
};
const reply = { message: { role: 'assistant', content: '你好' }, done: true, prompt_eval_count: 3, eval_count: 7 };
const native = {
  key: id,
  display_name: '演示',
  type: 'llm',
  format: 'mlx',
  size_bytes: 123456,
  params_string: '7B',
  max_context_length: 8192,
  quantization: { name: 'Q4' },
  loaded_instances: [{ id, config: { context_length: 4096 } }],
  capabilities: { vision: false, trained_for_tool_use: true },
};
type Handler = (res: ServerResponse, body: Record<string, unknown>) => void;
async function fixture(provider: LocalProviderId = 'ollama') {
  const responses: Record<string, unknown> = {
    '/api/version': { version: '0.12.1' },
    '/api/tags': { models: [tag] },
    '/api/show': meta,
    '/api/ps': { models: [tag] },
    '/api/chat': reply,
    '/v1/models': { data: [{ id }] },
    '/api/v1/models': { models: [native] },
    '/v1/chat/completions': {
      choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    },
  };
  const handlers: Record<string, Handler> = {};
  const requests: Array<{ path: string; body: Record<string, unknown>; headers: unknown }> = [];
  const server = createServer(async (req, res) => {
    const path = req.url!;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    requests.push({ path, body, headers: req.headers });
    if (handlers[path]) return handlers[path](res, body);
    if (!responses[path]) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(responses[path]));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('test server did not bind');
  const service = { provider, port: addr.port };
  const model = { service, modelId: id };
  function stop() {
    server.close();
    server.closeAllConnections();
  }
  cleanup.push(stop);
  const link = { issues: ['deviceDisabled'], peers: [] as unknown[] };
  const status = { running: true, port: addr.port };
  probe.mockImplementation(async (_file: string, [kind]: string[]) => ({
    stdout: JSON.stringify(kind === 'server' ? status : link),
  }));
  return { service, model, handlers, responses, requests, stop, link, status };
}
function split(res: ServerResponse, content: string) {
  const buf = Buffer.from(content);
  const offset = buf.indexOf(Buffer.from('你')) + 1;
  res.write(buf.subarray(0, offset));
  setTimeout(() => res.end(buf.subarray(offset)), 8);
}

describe('local model transport', () => {
  it('pins default IPs and ports without consulting proxy or model environment variables', () => {
    vi.stubEnv('OLLAMA_HOST', 'https://example.invalid');
    expect(endpoint({ provider: 'ollama' })).toEqual({ provider: 'ollama', host: '127.0.0.1', port: 11434 });
    expect(endpoint({ provider: 'lmstudio', host: '::1' })).toMatchObject({ host: '::1', port: 1234 });
  });
  it.each([
    { host: 'example.org' },
    { host: '127.0.0.1@other' },
    { host: '0.0.0.0' },
    { host: '::ffff:127.0.0.1' },
    { host: 'localhost' },
    { url: 'https://example.org' },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { port: '11434' },
  ])('rejects %j', async (patch) => {
    const service = { provider: 'ollama', ...patch } as LocalServiceConfig;
    expect(await detectLocalService(service)).toMatchObject({ errorCode: 'INVALID_ENDPOINT' });
    await expect(listLocalModels(service)).rejects.toMatchObject({ code: 'INVALID_ENDPOINT' });
  });
  it('distinguishes service down, auth required, an incompatible API and an empty list', async () => {
    const { service, handlers, responses, stop } = await fixture();
    expect(await detectLocalService(service)).toMatchObject({ status: 'online', version: '0.12.1' });
    responses['/api/tags'] = { models: [] };
    expect(await listLocalModels(service)).toEqual([]);
    handlers['/api/version'] = (r) => r.writeHead(401).end('secret');
    expect(await detectLocalService(service)).toMatchObject({ status: 'unauthorized' });
    handlers['/api/version'] = (r) => r.end('<html>secret</html>');
    expect(await detectLocalService(service)).toMatchObject({ status: 'incompatible' });
    stop();
    expect(await detectLocalService(service)).toMatchObject({ status: 'offline' });
  });
  it('refuses redirects even for a chat or metadata response and makes no forwarded request', async () => {
    const dest = await fixture();
    const { model, handlers, service } = await fixture();
    handlers['/api/chat'] = (r) =>
      r.writeHead(307, { Location: 'http://127.0.0.1:' + dest.service.port + '/other' }).end();
    expect(await testLocalModel(model)).toMatchObject({ errorCode: 'REDIRECT_BLOCKED' });
    handlers['/api/show'] = (r) => r.writeHead(302, { Location: 'https://example.invalid' }).end();
    await expect(listLocalModels(service)).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' });
    expect(dest.requests).toEqual([]);
  });
  it('rejects worker access and pre-aborted requests before discovery', async () => {
    const { model, requests } = await fixture();
    expect((await runLocalModel(model, 'text', { mode: 'worker' } as unknown as LocalRunOptions)).errorCode).toBe(
      'READONLY_REQUIRED',
    );
    const signal = AbortSignal.abort(new Error('sensitive'));
    expect(await testLocalModel(model, { signal })).toMatchObject({ errorCode: 'CANCELLED' });
    expect(requests).toHaveLength(0);
  });
  it('cancels on the first output and does not process later frames', async () => {
    const { model, handlers } = await fixture();
    const controller = new AbortController();
    handlers['/api/chat'] = (res) =>
      res.end(JSON.stringify({ ...reply, done: false }) + '\n' + JSON.stringify(reply) + '\n');
    const send = vi.fn(() => controller.abort());
    const result = await runLocalModel(model, 'Hi', { ...opts, signal: controller.signal, onOutput: send });
    expect(result.errorCode).toBe('CANCELLED');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('sets a total deadline even after headers and partial output, without retrying', async () => {
    const { model, requests, handlers } = await fixture();
    handlers['/api/chat'] = (r) => r.write('{"message":{"content":"x"},"done":false}\n');
    const result = await runLocalModel(model, 'Hi', { ...opts, timeoutMs: 500 });
    expect(result.errorCode).toBe('TIMEOUT');
    expect(requests.filter((q) => q.path === '/api/chat')).toHaveLength(1);
  });
  it('handles HTTP failures and invalid or truncated frames without logging private payloads', async () => {
    const { model, handlers } = await fixture();
    handlers['/api/chat'] = (r) => r.writeHead(500).end('secret');
    const result = await testLocalModel(model);
    expect(result.errorCode).toBe('HTTP_ERROR');
    expect(JSON.stringify(result)).not.toContain('secret');
    handlers['/api/chat'] = (r) => r.end('{"secret":');
    expect((await testLocalModel(model)).errorCode).toBe('INVALID_RESPONSE');
    handlers['/api/chat'] = (r) => r.end('{"message":{"content":"half"},"done":false}\n');
    expect((await runLocalModel(model, 'Hi', opts)).errorCode).toBe('STREAM_INTERRUPTED');
    delete handlers['/api/chat'];
    expect((await testLocalModel(model)).ok).toBe(true);
  });
});

describe('Ollama', () => {
  it('discovers metadata, separates running from installed and keeps uncertain fields unknown', async () => {
    const { model, service, responses } = await fixture();
    const [info] = await listLocalModels(service);
    expect(info).toMatchObject({
      source: 'local',
      dispatchAllowed: true,
      parameterSize: '8B',
      sizeBytes: tag.size,
      quantization: 'Q4_K_M',
      loaded: true,
      capabilities: {
        vision: 'supported',
        toolCalling: 'supported',
        contextLength: 32768,
        structuredOutput: 'unknown',
      },
    });
    responses['/api/ps'] = { models: [] };
    responses['/api/show'] = { model_info: meta.model_info };
    expect((await getLocalModelCapabilities(model)).vision).toBe('unknown');
    expect((await listLocalModels(service))[0].loaded).toBe(false);
  });
  it('revalidates local evidence before test or dispatch even after selection', async () => {
    const { model, service, responses, requests } = await fixture();
    expect((await listLocalModels(service))[0].dispatchAllowed).toBe(true);
    responses['/api/show'] = { ...meta, remote_host: 'https://example.invalid' };
    expect((await testLocalModel(model)).errorCode).toBe('REMOTE_MODEL_BLOCKED');
    responses['/api/show'] = {};
    expect((await runLocalModel(model, 'private', opts)).errorCode).toBe('SOURCE_UNVERIFIED');
    responses['/api/tags'] = { models: [] };
    expect((await testLocalModel(model)).errorCode).toBe('MODEL_NOT_FOUND');
    expect(requests.some((x) => x.path === '/api/chat')).toBe(false);
    expect(JSON.stringify(requests)).not.toContain('private');
  });
  it('uses metadata rather than suggestive names or returned URLs', async () => {
    const { service, responses } = await fixture();
    responses['/api/tags'] = {
      models: [
        { ...tag, name: 'local-vision', remote_model: 'external' },
        { ...tag, name: 'vision-model' },
      ],
    };
    responses['/api/show'] = {};
    const [cloud, missing] = await listLocalModels(service);
    expect(cloud.source).toBe('cloud');
    expect(missing.capabilities.vision).toBe('unknown');
    expect(missing.dispatchAllowed).toBe(false);
  });
  it('passes only allowed context, decodes split Chinese and counts final usage once', async () => {
    const { model, requests, handlers } = await fixture();
    const seen = vi.fn();
    handlers['/api/chat'] = (r) =>
      split(
        r,
        [
          { message: { content: '你好', thinking: 'hidden' }, done: false },
          { ...reply, message: { content: '！' } },
        ]
          .map((x) => JSON.stringify(x))
          .join('\r\n'),
      );
    const result = await runLocalModel(model, 'new', {
      ...opts,
      systemPrompt: 'sys',
      history: [{ role: 'assistant', content: 'past' }],
      onOutput: seen,
      usageTag: { kind: 'direct', taskId: 'private' },
    });
    expect(result).toMatchObject({ ok: true, text: '你好！', tokens: 10, usage: { inputTokens: 3, outputTokens: 7 } });
    expect(seen.mock.calls).toEqual([
      ['你好', 'stdout'],
      ['！', 'stdout'],
    ]);
    expect(requests.at(-1)?.body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: 'past' },
      { role: 'user', content: 'new' },
    ]);
    expect(JSON.stringify(requests)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('hidden');
  });
  it('validates structured JSON and keeps missing token totals distinct from zero', async () => {
    const { model, responses, requests } = await fixture();
    const schema = {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
      additionalProperties: false,
    };
    responses['/api/chat'] = { message: { content: '{"answer":"yes"}' }, done: true };
    const result = await runLocalModel(model, 'ask', { ...opts, schema, stream: false });
    expect(result.structured).toEqual({ answer: 'yes' });
    expect(result.tokens).toBeUndefined();
    expect(requests.at(-1)?.body.format).toEqual(schema);
    responses['/api/chat'] = { ...reply, message: { content: '{"answer":3}' }, prompt_eval_count: 0, eval_count: 0 };
    expect(await runLocalModel(model, 'ask', { ...opts, schema })).toMatchObject({
      errorCode: 'INVALID_STRUCTURED_OUTPUT',
      tokens: 0,
    });
    expect(
      (await runLocalModel(model, 'ask', { ...opts, schema: { $ref: 'https://example.invalid/schema' } })).errorCode,
    ).toBe('UNSUPPORTED_CAPABILITY');
  });
  it('learns features only from successful responses and isolates observations by digest', async () => {
    const { service, model, responses, handlers } = await fixture();
    responses['/api/show'] = { model_info: meta.model_info };
    const before = await getLocalModelCapabilities(model);
    expect(before).toMatchObject({ text: 'unknown', streaming: 'unknown', structuredOutput: 'unknown' });
    handlers['/api/chat'] = (r) =>
      r.end(
        [
          JSON.stringify({ done: false, message: { content: '{"a":1}' } }),
          JSON.stringify({ ...reply, message: { content: '' } }),
        ].join('\n'),
      );
    const result = await runLocalModel(model, 'ask', { ...opts, format: 'json' });
    expect(result.structured).toEqual({ a: 1 });
    expect(await getLocalModelCapabilities(model)).toMatchObject({
      text: 'supported',
      streaming: 'supported',
      structuredOutput: 'supported',
    });
    const replacement = { ...tag, digest: 'b'.repeat(64) };
    responses['/api/tags'] = { models: [replacement] };
    responses['/api/ps'] = { models: [] };
    expect((await listLocalModels(service))[0].capabilities).toEqual(before);
  });
  it('rejects ambiguous identity, an unavailable model and generation after a stale list', async () => {
    const { service, model, responses, handlers, requests } = await fixture();
    responses['/api/tags'] = { models: [tag, tag] };
    await expect(listLocalModels(service)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    responses['/api/tags'] = { models: [{ ...tag, digest: 'missing' }] };
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
    responses['/api/tags'] = { models: [tag] };
    handlers['/api/show'] = (r) => r.writeHead(404).end();
    expect((await testLocalModel(model)).errorCode).toBe('MODEL_NOT_FOUND');
    expect(requests.some((r) => r.path === '/api/chat')).toBe(false);
  });
  it('retains token evidence even if context length cuts the answer short', async () => {
    const { model, responses } = await fixture();
    responses['/api/chat'] = { ...reply, done_reason: 'length' };
    expect(await testLocalModel(model)).toMatchObject({ ok: false, errorCode: 'STREAM_INTERRUPTED', tokens: 10 });
  });
  it('returns inert tool calls without invoking a command or writing a file', async () => {
    const dir = tempDir();
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'marker');
    writeFileSync(file, 'before');
    const { model, responses } = await fixture();
    const fn = { name: 'writeFile', arguments: { file, content: 'after' } };
    responses['/api/chat'] = { ...reply, message: { content: '', tool_calls: [{ function: fn }] } };
    const result = await runLocalModel(model, 'test', {
      ...opts,
      tools: [{ name: 'writeFile', parameters: { type: 'object' } }],
    });
    expect(result.toolCalls).toEqual([fn]);
    expect(readFileSync(file, 'utf8')).toBe('before');
    expect(readdirSync(dir)).toEqual(['marker']);
  });
});

describe('LM Studio', () => {
  it('requires native metadata plus disabled LM Link on the same port, without trusting client flags', async () => {
    const { service, model, link, status, requests } = await fixture('lmstudio');
    expect(await detectLocalService(service)).toMatchObject({ status: 'online' });
    expect(probe).not.toHaveBeenCalled();
    const [item] = await listLocalModels(service);
    expect(item).toMatchObject({
      source: 'local',
      loaded: true,
      dispatchAllowed: true,
      parameterSize: '7B',
      capabilities: { contextLength: 4096, vision: 'unsupported', toolCalling: 'supported' },
    });
    expect(probe.mock.calls.map((x) => x[1])).toEqual([
      ['server', 'status', '--json'],
      ['link', 'status', '--json'],
    ]);
    link.issues = [];
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
    status.port++;
    link.issues = ['deviceDisabled'];
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
    expect(requests.some((r) => r.path === '/v1/chat/completions')).toBe(false);
  });
  it('lists compatible-only entries but blocks unknown and remote model sources', async () => {
    const { service, responses, model, requests } = await fixture('lmstudio');
    delete responses['/api/v1/models'];
    expect((await listLocalModels(service))[0]).toMatchObject({
      id,
      source: 'unknown',
      loaded: 'unknown',
      dispatchAllowed: false,
    });
    responses['/api/v1/models'] = { models: [{ ...native, is_remote: true }] };
    expect((await testLocalModel(model)).errorCode).toBe('REMOTE_MODEL_BLOCKED');
    responses['/api/v1/models'] = { models: [native] };
    probe.mockRejectedValue(new Error('not installed'));
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
    expect(requests.some((r) => r.path === '/v1/chat/completions')).toBe(false);
  });
  it('fails closed for conflicting LM Link state and duplicate native matches', async () => {
    const { link, model, responses } = await fixture('lmstudio');
    link.peers.push({ id: 'remote' });
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
    link.peers = [];
    responses['/api/v1/models'] = { models: [native, { ...native, format: 'gguf' }] };
    expect((await testLocalModel(model)).errorCode).toBe('SOURCE_UNVERIFIED');
  });
  it('rejects known unsupported model features before sending the prompt', async () => {
    const { model, responses, requests } = await fixture('lmstudio');
    responses['/api/v1/models'] = {
      models: [{ ...native, capabilities: { structured_output: false, trained_for_tool_use: false } }],
    };
    expect((await runLocalModel(model, 'ask', { ...opts, format: 'json' })).errorCode).toBe('UNSUPPORTED_CAPABILITY');
    expect(
      (await runLocalModel(model, 'ask', { ...opts, tools: [{ name: 'test', parameters: { type: 'object' } }] }))
        .errorCode,
    ).toBe('UNSUPPORTED_CAPABILITY');
    expect(requests.some((r) => r.path === '/v1/chat/completions')).toBe(false);
  });
  it('reads OpenAI non-streaming content, structured output and reported token totals', async () => {
    const { model, responses, requests } = await fixture('lmstudio');
    expect(await testLocalModel(model)).toMatchObject({ text: 'OK', tokens: 5, ok: true });
    responses['/v1/chat/completions'] = {
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { total_tokens: 12 },
    };
    const result = await runLocalModel(model, 'ask', { ...opts, stream: false, schema: { type: 'object' } });
    expect(result.structured).toEqual({ ok: true });
    expect(result.tokens).toBe(12);
    expect(requests.at(-1)?.body.response_format).toMatchObject({ type: 'json_schema' });
  });
  it('parses SSE, ignores heartbeats and joins split tool arguments and UTF-8 content', async () => {
    const { model, handlers } = await fixture('lmstudio');
    const data = (v: unknown) => 'data: ' + JSON.stringify(v) + '\r\n\r\n';
    const delta = (v: unknown) => data({ choices: [{ delta: v }] });
    handlers['/v1/chat/completions'] = (r) =>
      split(
        r,
        ':keepalive\n\n' +
          delta({
            role: 'assistant',
            content: '你好',
            tool_calls: [{ index: 0, id: 'a', function: { name: 'get', arguments: '{"x":' } }],
          }) +
          delta({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }) +
          data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) +
          data({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 6 } }) +
          'data: [DONE]\n\n',
      );
    const result = await runLocalModel(model, 'ask', opts);
    expect(result).toMatchObject({
      ok: true,
      text: '你好',
      tokens: 11,
      toolCalls: [{ id: 'a', name: 'get', arguments: { x: 1 } }],
    });
  });
  it('rejects malformed data, SSE errors and missing terminators', async () => {
    const { model, handlers } = await fixture('lmstudio');
    const call = () => runLocalModel(model, 'ask', opts);
    handlers['/v1/chat/completions'] = (r) => r.end('data: {no}\n\n');
    expect((await call()).errorCode).toBe('INVALID_RESPONSE');
    handlers['/v1/chat/completions'] = (r) => r.end('data: {"error":{"message":"secret"}}\n\n');
    expect((await call()).errorCode).toBe('HTTP_ERROR');
    handlers['/v1/chat/completions'] = (r) => r.end('data: {"choices":[{"delta":{"content":"text"}}]}\n\n');
    expect((await call()).errorCode).toBe('STREAM_INTERRUPTED');
  });
});
