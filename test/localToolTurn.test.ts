import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import type { ToolCall, ToolMessage, TurnRequest } from '../src/core/engine/protocol.js';
import { localToolTurn, runLocalModel, type LocalProviderId } from '../src/core/localModels/index.js';

const { status } = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('node:child_process', async (original) => {
  const { promisify } = await import('node:util');
  return {
    ...(await original<typeof import('node:child_process')>()),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: status }),
  };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  status.mockReset();
});

const modelId = 'test:local';
const tool = {
  name: 'read_file',
  description: 'Read one file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
};
const initial: ToolMessage[] = [
  { role: 'system', content: 'Use tools.' },
  { role: 'user', content: 'private task' },
];
function turn(messages = initial): TurnRequest {
  return { messages, tools: [tool], timeoutMs: 5000, signal: new AbortController().signal };
}

async function fixture(provider: LocalProviderId = 'ollama') {
  const path = provider === 'ollama' ? '/api/chat' : '/v1/chat/completions';
  const link = { issues: ['deviceDisabled'], peers: [] as unknown[] };
  const show = { model_info: { 'general.architecture': 'fake' }, capabilities: ['completion', 'tools'], streaming: true };
  const capabilities = { trained_for_tool_use: true, streaming: true };
  const tag = { name: modelId, digest: 'b'.repeat(64), size: 1234, details: { format: 'gguf' }, remote: false };
  const native = { key: modelId, format: 'gguf', type: 'llm', size_bytes: 1234, capabilities };
  const metadata: Record<string, unknown> = {
    '/api/tags': { models: [tag] },
    '/api/ps': { models: [] },
    '/api/show': show,
    '/v1/models': { data: [{ id: modelId }] },
    '/api/v1/models': { models: [native] },
  };
  const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
  const chats: Record<string, unknown>[] = [];
  const handlers: Record<string, (res: ServerResponse) => void> = {};
  const server = createServer(async (req, res) => {
    const url = req.url!;
    req.setEncoding('utf8');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    sent.push({ path: url, body });
    if (url === path) chats.push(body);
    if (handlers[url]) handlers[url](res);
    else if (metadata[url]) res.end(JSON.stringify(metadata[url]));
    else res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing loopback address');
  const service = { provider, port: address.port };
  status.mockImplementation(async (_file: string, [kind]: string[]) => ({
    stdout: JSON.stringify(kind === 'server' ? { running: true, port: address.port } : link),
  }));
  function reply(data: unknown) {
    handlers[path] = (res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  }
  return { ref: { service, modelId }, path, handlers, reply, sent, chats, link, tag, capabilities, show };
}

const fn = (path: string) => ({ name: tool.name, arguments: { path } });
const result = ({ id, name }: ToolCall, content: string): ToolMessage => ({ role: 'tool', id, name, content });
const sse = (event: unknown) => 'data: ' + JSON.stringify(event) + '\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';

it.each(['ollama', 'lmstudio'] as const)('checks the non-streaming probe nonce on %s', async (provider) => {
  const { ref, chats, reply, show, capabilities } = await fixture(provider);
  show.streaming = false;
  capabilities.streaming = false;
  const probe = {
    name: 'hub_probe',
    description: 'Return nonce.',
    parameters: {
      type: 'object',
      properties: { nonce: { type: 'string', const: 'sample' } },
      required: ['nonce'],
      additionalProperties: false,
    },
  };
  const request = { ...turn(), tools: [probe] };
  function respond(nonce: string) {
    const args = provider === 'ollama' ? { nonce } : JSON.stringify({ nonce });
    const call = { id: 'p1', type: 'function', function: { name: probe.name, arguments: args } };
    const message = { role: 'assistant', content: '', tool_calls: [call] };
    reply(provider === 'ollama' ? { done: true, message } : { choices: [{ finish_reason: 'tool_calls', message }] });
  }
  respond('sample');
  const first = await localToolTurn(ref, request);
  expect(first.calls).toEqual([{ id: 'p1', name: probe.name, arguments: { nonce: 'sample' } }]);
  const repeated = await localToolTurn(ref, {
    ...request,
    messages: [...initial, { role: 'assistant', content: '', calls: first.calls! }, result(first.calls![0], 'OK')],
  });
  expect(repeated).toMatchObject({ ok: false, errorCode: 'INVALID_RESPONSE', dispatched: true });
  respond('different');
  expect(await localToolTurn(ref, request)).toMatchObject({ ok: false, errorCode: 'INVALID_RESPONSE', dispatched: true });
  expect(chats).toHaveLength(3);
});

it('round trips Ollama calls, IDs, native argument objects and parallel results without automatic execution', async () => {
  const { ref, path, handlers, reply, chats, show } = await fixture();
  const calls = [{ function: fn('中文') }, { function: fn('other') }];
  handlers[path] = (res) => res.end([
    { done: false, message: { content: '计划', thinking: 'secret', tool_calls: calls } },
    { done: true, prompt_eval_count: 5, eval_count: 4 },
  ].map((item) => JSON.stringify(item)).join('\n'));
  const request = Object.assign(turn(), { cwd: 'secret', stream: false, workerAccess: 'secret' });
  const first = await localToolTurn(ref, request);
  expect(first).toMatchObject({ ok: true, dispatched: true, text: '计划', tokens: 9, stdout: '', stderr: '' });
  expect(first.calls).toEqual([expect.objectContaining(fn('中文')), expect.objectContaining(fn('other'))]);
  const [a, b] = first.calls!;
  expect(a.id).toBeTruthy();
  expect(a.id).not.toBe(b.id);
  expect(JSON.stringify(first)).not.toContain('secret');
  expect(chats).toHaveLength(1);
  expect(chats[0]).toMatchObject({ model: modelId, stream: true, messages: initial, tools: [{ type: 'function', function: tool }] });
  expect(JSON.stringify(chats)).not.toContain('secret');

  show.streaming = false;
  reply({ done: true, message: { content: 'OK' }, prompt_eval_count: 0, eval_count: 0 });
  const next = turn([...initial, { role: 'assistant', content: first.text, calls: [a, b] }, result(a, '甲'), result(b, '乙')]);
  expect(await localToolTurn(ref, next)).toMatchObject({ ok: true, tokens: 0, text: 'OK', calls: [] });
  expect(chats).toHaveLength(2);
  expect(chats[1].stream).toBe(false);
  expect(chats[1].messages).toEqual([
    ...initial,
    { role: 'assistant', content: '计划', tool_calls: [{ id: a.id, function: fn('中文') }, { id: b.id, function: fn('other') }] },
    { role: 'tool', content: '甲', tool_name: tool.name, tool_call_id: a.id },
    { role: 'tool', content: '乙', tool_name: tool.name, tool_call_id: b.id },
  ]);
});

it('reassembles indexed LM Studio SSE fragments and echoes JSON strings and tool_call_id on the next turn', async () => {
  const { ref, path, handlers, chats, capabilities, reply } = await fixture('lmstudio');
  const delta = (tool_calls: unknown[]) => sse({ choices: [{ delta: { tool_calls } }] });
  handlers[path] = (res) => res.end(
    delta([
      { index: 1, type: 'function', id: 'b', function: { name: 'read_', arguments: '{"path":' } },
      { index: 0, type: 'function', id: 'a', function: { name: tool.name, arguments: '{"path":"中文"}' } },
    ]) +
    delta([{ index: 1, function: { name: 'file', arguments: '"other"}' } }]) +
    sse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) +
    sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }) + done,
  );
  const first = await localToolTurn(ref, turn());
  expect(first).toMatchObject({ ok: true, text: '', tokens: 7, dispatched: true });
  expect(first.calls).toEqual([{ id: 'a', ...fn('中文') }, { id: 'b', ...fn('other') }]);
  expect(chats).toHaveLength(1);
  expect(chats[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  const [a, b] = first.calls!;
  capabilities.streaming = false;
  reply({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] });
  const next = turn([...initial, { role: 'assistant', content: '', calls: [a, b] }, result(a, '甲'), result(b, '乙')]);
  const second = await localToolTurn(ref, next);
  expect(second).toMatchObject({ ok: true, text: 'OK', calls: [] });
  expect(second.tokens).toBeUndefined();
  expect(chats[1].stream).toBe(false);
  expect(chats[1]).not.toHaveProperty('stream_options');
  expect(chats[1].messages).toEqual([
    ...initial,
    { role: 'assistant', content: '', tool_calls: [
      { id: 'a', type: 'function', function: { name: tool.name, arguments: '{"path":"中文"}' } },
      { id: 'b', type: 'function', function: { name: tool.name, arguments: '{"path":"other"}' } },
    ] },
    { role: 'tool', content: '甲', tool_call_id: 'a' },
    { role: 'tool', content: '乙', tool_call_id: 'b' },
  ]);
});

it('rejects unmatched or repeated history and unsupported definitions before discovery', async () => {
  const { ref, sent } = await fixture();
  const call = { id: 'a', ...fn('one') };
  const assistant: ToolMessage = { role: 'assistant', content: '', calls: [call] };
  const reply = result(call, 'result');
  for (const invalid of [
    turn([...initial, reply]),
    turn([...initial, assistant]),
    turn([...initial, assistant, result({ ...call, name: 'other' }, 'result')]),
    turn([...initial, assistant, reply, assistant, reply]),
    { ...turn(), tools: [tool, tool] },
    { ...turn(), tools: [{ ...tool, parameters: { $ref: 'external' } }] },
  ]) {
    expect(await localToolTurn(ref, invalid)).toMatchObject({ ok: false, dispatched: false });
  }
  expect(sent).toHaveLength(0);
});

it('rejects whole batches containing undeclared, malformed, duplicate, or oversized calls with usage intact', async () => {
  const { ref, chats, reply } = await fixture();
  const call = { id: 'a', function: fn('one') };
  const invalid = [
    [{ ...call, id: 'x'.repeat(129) }],
    [{ ...call, id: 'a\nb' }],
    [call, call],
    [call, { id: 'b', function: { name: 'unlisted', arguments: {} } }],
    [{ function: { name: tool.name, arguments: '{"path":' } }],
    [{ function: { name: tool.name, arguments: { path: 3 } } }],
    [{ function: { name: tool.name, arguments: [] } }],
    [{ function: fn('中'.repeat(11_000)) }],
    Array.from({ length: 9 }, () => ({ function: fn('one') })),
  ];
  for (const tool_calls of invalid) {
    reply({ done: true, message: { content: 'secret', tool_calls }, prompt_eval_count: 2, eval_count: 3 });
    const answer = await localToolTurn(ref, turn());
    expect(answer).toMatchObject({ ok: false, errorCode: 'INVALID_RESPONSE', dispatched: true, text: '', tokens: 5 });
    expect(answer.calls).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain('secret');
  }
  expect(chats).toHaveLength(invalid.length);
});

it('rejects missing or conflicting OpenAI IDs and truncated streams, including usage after truncation', async () => {
  const { ref, path, handlers, reply } = await fixture('lmstudio');
  const call = { function: { name: tool.name, arguments: '{"path":"x"}' } };
  reply({ choices: [{ message: { tool_calls: [call] }, finish_reason: 'tool_calls' }] });
  expect(await localToolTurn(ref, turn())).toMatchObject({ ok: false, errorCode: 'INVALID_RESPONSE' });
  const first = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', ...call }] } }] });
  handlers[path] = (res) => res.end(first + sse({ choices: [{ delta: {
    tool_calls: [{ index: 0, id: 'b', function: {} }],
  } }] }) + done);
  expect(await localToolTurn(ref, turn())).toMatchObject({ ok: false, errorCode: 'INVALID_RESPONSE' });
  handlers[path] = (res) => res.end(first);
  expect(await localToolTurn(ref, turn())).toMatchObject({ ok: false, errorCode: 'STREAM_INTERRUPTED' });
  handlers[path] = (res) => res.end(first + sse({ choices: [{ delta: {}, finish_reason: 'length' }] }) +
    sse({ choices: [], usage: { total_tokens: 7 } }) + done);
  const truncated = await localToolTurn(ref, turn());
  expect(truncated).toMatchObject({ ok: false, dispatched: true, errorCode: 'STREAM_INTERRUPTED', tokens: 7 });
  expect(truncated.calls).toBeUndefined();
});

it('rechecks LM Link and declared capability before every request', async () => {
  const { ref, chats, capabilities, link, sent } = await fixture('lmstudio');
  capabilities.trained_for_tool_use = false;
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'UNSUPPORTED_CAPABILITY', dispatched: false });
  capabilities.trained_for_tool_use = true;
  link.peers.push({ remote: true });
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'SOURCE_UNVERIFIED', dispatched: false });
  expect(status).toHaveBeenCalledTimes(4);
  expect(chats).toHaveLength(0);
  expect(JSON.stringify(sent)).not.toContain('private task');
});

it('rechecks local source after a successful turn and blocks redirects and remote replies without retry', async () => {
  const { ref, tag, chats, path, handlers, reply } = await fixture();
  reply({ done: true, message: { content: 'OK' } });
  expect(await localToolTurn(ref, turn())).toMatchObject({ ok: true, dispatched: true });
  tag.remote = true;
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'REMOTE_MODEL_BLOCKED', dispatched: false });
  expect(chats).toHaveLength(1);
  tag.remote = false;
  handlers[path] = (res) => res.writeHead(307, { Location: '/api/chat' }).end();
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'REDIRECT_BLOCKED', dispatched: true });
  reply({ done: true, source: 'remote', message: { content: 'secret' } });
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'REMOTE_MODEL_BLOCKED', dispatched: true, text: '' });
  expect(chats).toHaveLength(3);
});

it('counts chat dispatch only and cancels pending metadata and running inference', async () => {
  const { ref, path, handlers, chats } = await fixture();
  const controller = new AbortController();
  handlers['/api/show'] = () => controller.abort();
  expect(await localToolTurn(ref, { ...turn(), signal: controller.signal })).toMatchObject({
    ok: false, errorCode: 'CANCELLED', dispatched: false,
  });
  handlers['/api/show'] = (res) => res.writeHead(503).end();
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'MODEL_UNAVAILABLE', dispatched: false });
  delete handlers['/api/show'];
  handlers[path] = (res) => res.writeHead(503).end();
  expect(await localToolTurn(ref, turn())).toMatchObject({ errorCode: 'MODEL_UNAVAILABLE', dispatched: true });
  const running = new AbortController();
  handlers[path] = () => running.abort();
  expect(await localToolTurn(ref, { ...turn(), signal: running.signal })).toMatchObject({
    ok: false, errorCode: 'CANCELLED', dispatched: true,
  });
  handlers[path] = (res) => res.write('{"done":false,"message":{"content":"secret"}}\n');
  expect(await localToolTurn(ref, { ...turn(), timeoutMs: 500 })).toMatchObject({
    ok: false, errorCode: 'TIMEOUT', dispatched: true, text: '',
  });
  expect(chats).toHaveLength(3);
});

it('keeps the old read-only API isolated from tool histories', async () => {
  const { ref, chats } = await fixture();
  const history = [{ role: 'tool', content: 'private result', name: tool.name, id: 'a' }];
  expect(await runLocalModel(ref, 'test', { mode: 'readonly', history: history as never })).toMatchObject({
    errorCode: 'INVALID_REQUEST', dispatched: false,
  });
  expect(chats).toHaveLength(0);
});
