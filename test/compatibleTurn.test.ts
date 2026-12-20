import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { compatibleToolTurn } from '../src/core/engine/compatibleTurn.js';
import type { ToolMessage, TurnRequest } from '../src/core/engine/protocol.js';

const endpoint = 'https://test.invalid/team/v1';
const secret = 'fake-secret-do-not-log';
const model = 'selected-model';
const send = vi.fn<typeof fetch>();
const tools = ['read_file', 'list_files'].map(name => ({
  name, description: name, parameters: { type: 'object', properties: { path: { type: 'string' } } },
}));
const input: ToolMessage[] = [{ role: 'system', content: 'test' }, { role: 'user', content: 'read' }];
function turn(request: Partial<TurnRequest> = {}, url = endpoint) {
  return compatibleToolTurn(model, url, {
    messages: input, tools, signal: new AbortController().signal, timeoutMs: 3000, ...request,
  });
}
const call = (id = 'call_1', name = 'read_file', args = '{"path":"测试.md"}') =>
  ({ id, type: 'function', function: { name, arguments: args } });
const choice = (message: object, finish_reason = 'tool_calls') =>
  ({ message: { role: 'assistant', ...message }, finish_reason });
const toolChoice = (...tool_calls: unknown[]) => choice({ content: null, tool_calls });
const stop = choice({ content: 'done' }, 'stop');
const history = { id: 'used', name: 'read_file', arguments: { path: 'a.txt' } };
const assistant: ToolMessage = { role: 'assistant', content: '', calls: [history] };
const result: ToolMessage = { role: 'tool', content: 'ok', id: history.id, name: history.name };

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_API_BASE', endpoint + '/');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'account-default');
  vi.stubEnv('AGENT_HUB_API_KEY', secret);
  vi.stubGlobal('fetch', send.mockReset());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('transports a probe as a single declared function, without synthesizing an answer or usage', async () => {
  const probe = {
    name: 'hub_probe', description: 'probe',
    parameters: { type: 'object', properties: { nonce: { type: 'string' } }, required: ['nonce'] },
  };
  const args = { nonce: 'test-once' };
  send.mockResolvedValueOnce(Response.json({ choices: [toolChoice(call('probe:1', probe.name, JSON.stringify(args)))] }));
  const reply = await turn({ tools: [probe] });
  expect(reply).toMatchObject({ ok: true, text: '', calls: [{ id: 'probe:1', name: 'hub_probe', arguments: args }] });
  expect(reply.tokens).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).tools).toEqual([{ type: 'function', function: probe }]);
});

it('makes one authenticated POST per turn and round-trips parallel tool results by ID', async () => {
  const calls = [call(), call('call_2', 'list_files', '{}')];
  send.mockResolvedValueOnce(Response.json({
    choices: [toolChoice(...calls)], usage: { prompt_tokens: 5, completion_tokens: 6 },
  }));
  const first = await turn();
  expect(send).toHaveBeenCalledTimes(1);
  expect(first).toMatchObject({
    ok: true, dispatched: true, text: '', tokens: 11, stdout: '', stderr: '',
    calls: [
      { name: 'read_file', id: 'call_1', arguments: { path: '测试.md' } },
      { name: 'list_files', id: 'call_2', arguments: {} },
    ],
  });
  const [url, init] = send.mock.calls[0];
  expect(url).toBe(endpoint + '/chat/completions');
  expect(init).toMatchObject({
    method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
  });
  expect(JSON.parse(String(init?.body))).toEqual({
    model, stream: false, messages: input, tools: tools.map(fn => ({ type: 'function', function: fn })),
  });
  send.mockResolvedValueOnce(Response.json({ choices: [stop], usage: { total_tokens: 0 } }));
  const next = await turn({ messages: [
    ...input,
    { role: 'assistant', content: first.text, calls: first.calls! },
    { role: 'tool', name: 'list_files', id: 'call_2', content: 'files' },
    { role: 'tool', name: 'read_file', id: 'call_1', content: 'contents' },
  ] });
  expect(next).toMatchObject({ ok: true, dispatched: true, text: 'done', tokens: 0 });
  expect(next.calls).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body)).messages).toEqual([
    ...input,
    { role: 'assistant', content: null, tool_calls: calls },
    { role: 'tool', tool_call_id: 'call_2', content: 'files' },
    { role: 'tool', tool_call_id: 'call_1', content: 'contents' },
  ]);
});

it('rereads the exact custom HTTPS base every turn and never borrows built-in provider keys', async () => {
  send.mockResolvedValueOnce(Response.json({ choices: [stop] }));
  expect((await turn()).ok).toBe(true);
  for (const other of [endpoint + '/', endpoint + '/other', endpoint.replace('team', 'other')])
    expect(await turn({}, other)).toMatchObject({ ok: false, dispatched: false });
  for (const other of ['http://test.invalid', endpoint + '?', endpoint + '#', endpoint + '?q=' + secret]) {
    vi.stubEnv('AGENT_HUB_API_BASE', other);
    expect(await turn({}, other)).toMatchObject({ ok: false, dispatched: false });
  }
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://other.invalid/v1');
  expect(await turn()).toMatchObject({ ok: false, dispatched: false });
  const qwen = 'https://maas.qianwenaiapi.com/compatible-mode/v1';
  for (const [key, value] of Object.entries({ BASE: qwen, MODEL: 'qwen', KEY: secret })) {
    vi.stubEnv('AGENT_HUB_API_' + key, undefined);
    vi.stubEnv('AGENT_HUB_QWEN_API_' + key, value);
  }
  expect(await turn({}, qwen)).toMatchObject({ ok: false, dispatched: false });
  expect(send).toHaveBeenCalledTimes(1);
});

it('rejects malformed histories, invalid tool definitions and cancelled requests before dispatch', async () => {
  const histories: ToolMessage[][] = [
    [result], [assistant], [assistant, result, result], [assistant, ...input, result],
    [assistant, { ...result, id: 'missing' }], [assistant, { ...result, name: 'list_files' }],
    [assistant, result, assistant, result], [{ ...assistant, calls: [{ ...history, arguments: [] }] }, result],
  ];
  for (const messages of histories)
    expect(await turn({ messages: [...input, ...messages] })).toMatchObject({ ok: false, dispatched: false });
  expect(await turn({ tools: [...tools, tools[0]] })).toMatchObject({ ok: false, dispatched: false });
  expect(await turn({ tools: [{ ...tools[0], name: 'do something' }] })).toMatchObject({ ok: false, dispatched: false });
  expect(await turn({ messages: [{ role: 'user', content: '你'.repeat(1_400_000) }] }))
    .toMatchObject({ ok: false, dispatched: false });
  expect(await turn({ timeoutMs: 0 })).toMatchObject({ ok: false, dispatched: false });
  expect(await turn({ signal: AbortSignal.abort(secret) })).toMatchObject({ ok: false, dispatched: false, error: '已取消' });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['empty call list', toolChoice()],
  ['missing ID', toolChoice(call(''))],
  ['invalid ID', toolChoice(call('bad id'))],
  ['oversized ID', toolChoice(call('x'.repeat(129)))],
  ['duplicate ID', toolChoice(call(), call())],
  ['reused ID', toolChoice(call('used'))],
  ['too many calls', toolChoice(...Array.from({ length: 9 }, (_, i) => call('c' + i)))],
  ['unknown function', toolChoice(call(), call('other', 'execute'))],
  ['wrong type', toolChoice({ ...call(), type: 'custom' })],
  ['non-string arguments', toolChoice({ ...call(), function: { name: 'read_file', arguments: {} } })],
  ['truncated JSON', toolChoice(call('a', 'read_file', '{"path":"'))],
  ['array arguments', toolChoice(call('a', 'read_file', '[]'))],
  ['non-finite number', toolChoice(call('a', 'read_file', '{"n":1e999}'))],
  ['unsafe property', toolChoice(call('a', 'read_file', '{"x":{"__proto__":{}}}'))],
  ['oversized UTF-8 arguments', toolChoice(call('a', 'read_file', JSON.stringify({ path: '你'.repeat(12000) })))],
  ['legacy function', choice({ content: 'hi', function_call: {} }, 'stop')],
  ['wrong role', choice({ role: 'tool', content: secret }, 'stop')],
  ['refusal', choice({ refusal: secret, tool_calls: [call()] })],
  ['truncated result', choice({ content: secret, tool_calls: [call()] }, 'length')],
  ['inconsistent stop', choice({ content: secret, tool_calls: [call()] }, 'stop')],
  ['blank result', choice({ content: '  ' }, 'stop')],
  ['missing finish reason', { message: { content: 'done' } }],
])('rejects the entire reply for %s, retaining only usage', async (_label, invalid) => {
  send.mockResolvedValueOnce(Response.json({ choices: [invalid], usage: { total_tokens: 19 } }));
  const reply = await turn({ messages: [...input, assistant, result] });
  expect(reply).toMatchObject({ ok: false, dispatched: true, tokens: 19, text: '', stdout: '', stderr: '' });
  expect(reply.calls).toBeUndefined();
  expect(JSON.stringify(reply)).not.toContain(secret);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([[401, 'auth'], [403, 'auth'], [429, 'rate-limit'], [503, 'service'], [307, 'service']] as const)(
  'preserves usage on HTTP %i and never echoes diagnostics or retries', async (status, errorKind) => {
    send.mockResolvedValueOnce(Response.json({
      error: { message: secret }, usage: { total_tokens: 3 },
    }, { status, headers: { Location: 'https://redirect.invalid/' } }));
    const response = await turn();
    expect(response).toMatchObject({ ok: false, dispatched: true, tokens: 3, errorKind });
    expect(JSON.stringify(response)).not.toContain(secret);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('keeps fetch errors, invalid UTF-8 and ambiguous envelopes out of results', async () => {
  send.mockRejectedValueOnce(Error(secret))
    .mockResolvedValueOnce(new Response(new Uint8Array([0xff])))
    .mockResolvedValueOnce(Response.json({ choices: [stop, stop] }))
    .mockResolvedValueOnce(Response.json({ choices: [stop], error: { message: secret } }));
  for (let i = 0; i < 4; i++) {
    const response = await turn();
    expect(response).toMatchObject({ ok: false, dispatched: true, errorKind: 'service' });
    expect(JSON.stringify(response)).not.toContain(secret);
  }
  expect(send).toHaveBeenCalledTimes(4);
});

it('enforces the byte limit while reading even without a Content-Length header', async () => {
  const cancel = vi.fn();
  send.mockResolvedValueOnce(new Response(new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(2_000_000));
      c.enqueue(new Uint8Array(2_000_001));
    },
    cancel,
  })));
  expect(await turn()).toMatchObject({ ok: false, dispatched: true });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('cancels a stalled body on timeout and propagates user cancellation to fetch after dispatch', async () => {
  const cancel = vi.fn();
  send.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
  expect(await turn({ timeoutMs: 25 })).toMatchObject({ ok: false, dispatched: true, error: expect.stringContaining('超时') });
  expect(cancel).toHaveBeenCalledTimes(1);
  const controller = new AbortController();
  send.mockImplementationOnce((_, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Error(secret)), { once: true });
  }));
  const pending = turn({ signal: controller.signal });
  controller.abort(secret);
  expect(await pending).toMatchObject({ ok: false, dispatched: true, error: '已取消' });
  expect(send).toHaveBeenCalledTimes(2);
});
