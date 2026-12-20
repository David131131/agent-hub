import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalAdapter } from '../src/core/adapters/local.js';
import { saveLocalChoice } from '../src/core/connections.js';
import { ConfigSchema, Hub } from '../src/core/index.js';
import { BudgetExceeded, meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { MockAdapter, tempDir } from './helpers.js';

// Simulate only the loopback server. Real model verification, HTTP dispatch,
// project identity, budget reservation and usage reporting run together.
const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.unstubAllEnvs();
});

const metadata = { model_info: { 'general.architecture': 'demo' }, capabilities: ['completion'], streaming: false };
const reply = {
  message: { role: 'assistant', content: '{"reply":"local","plan":null}' },
  done: true,
  prompt_eval_count: 4,
  eval_count: 3,
};

async function fixture() {
  const home = tempDir('agent-hub-dispatch-');
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  vi.stubEnv('AGENT_HUB_HOME', home);
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const model = 'selected:latest';
  const tag = { name: model, size: 123456, digest: 'a'.repeat(64), details: { format: 'gguf' } };
  const requests: { path: string; body: string }[] = [];
  const handlers: Record<string, (res: ServerResponse) => void> = {
    '/api/tags': res => res.end(JSON.stringify({ models: [tag] })),
    '/api/ps': res => res.end(JSON.stringify({ models: [] })),
    '/api/show': res => res.end(JSON.stringify(metadata)),
    '/api/chat': res => res.end(JSON.stringify(reply)),
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = req.url!;
    requests.push({ path, body });
    if (handlers[path]) handlers[path](res);
    else res.writeHead(404).end();
  });
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing test port');
  saveLocalChoice({ provider: 'ollama', model, port: address.port });
  saveUsageSettings(cwd, { mode: 'local-only', dailyLimit: 1 });
  const ollama = new LocalAdapter('ollama');
  const adapter = meteredAdapters(cwd, { ollama }).ollama!;
  const send = (signal?: AbortSignal) => adapter.run('test message', { cwd, mode: 'readonly', signal });
  const chats = () => requests.filter(r => r.path === '/api/chat');
  return { cwd, ollama, handlers, requests, send, chats };
}

it('refunds a local-only source rejection, admits one real Hub request and never sends blocked content', async () => {
  const { cwd, ollama, handlers, requests, chats } = await fixture();
  const claude = new MockAdapter('claude', () => ({ text: 'unexpected cloud call' }));
  const hub = await Hub.open(cwd, {
    config: ConfigSchema.parse({ enabledAgents: ['ollama', 'claude'], lead: 'ollama' }),
    adapters: { ollama, claude },
  });
  const show = handlers['/api/show'];
  // A previously verified local model can change between Hub.open and chat.
  handlers['/api/show'] = res => res.end(JSON.stringify({ ...metadata, remote_host: 'https://example.invalid' }));
  await expect(hub.chat('blocked-private-message')).rejects.toThrow(/本地模式/);
  expect(chats()).toHaveLength(0);
  expect(await usageReport(cwd)).toMatchObject({ today: 0, records: [] });
  handlers['/api/show'] = show;
  await expect(hub.chat('admitted-message')).resolves.toMatchObject({ agent: 'ollama', reply: 'local' });
  await expect(hub.chat('over-budget-message')).rejects.toBeInstanceOf(BudgetExceeded);
  expect(claude.calls).toHaveLength(0);
  expect(chats()).toHaveLength(1);
  expect(JSON.parse(chats()[0].body)).toMatchObject({ model: 'selected:latest', stream: false });
  expect(chats()[0].body).toContain('admitted-message');
  expect(JSON.stringify(requests)).not.toMatch(/blocked-private-message|over-budget-message/);
  expect(await usageReport(cwd)).toMatchObject({
    today: 1, records: [{ agent: 'ollama', result: 'ok', tokens: 7 }], projects: [{ calls: 1, tokens: 7 }],
  });
});

it('distinguishes identical 503 errors on model lookup and inference with a daily limit of one', async () => {
  const { cwd, handlers, send, chats } = await fixture();
  const show = handlers['/api/show'];
  handlers['/api/show'] = res => res.writeHead(503).end();
  await expect(send()).resolves.toMatchObject({ errorCode: 'MODEL_UNAVAILABLE', dispatched: false });
  expect(chats()).toHaveLength(0);
  expect(await usageReport(cwd)).toMatchObject({ today: 0, records: [] });
  handlers['/api/show'] = show;
  handlers['/api/chat'] = res => res.writeHead(503).end();
  await expect(send()).resolves.toMatchObject({ errorCode: 'MODEL_UNAVAILABLE', dispatched: true });
  await expect(send()).rejects.toBeInstanceOf(BudgetExceeded);
  expect(chats()).toHaveLength(1);
  expect(await usageReport(cwd)).toMatchObject({ today: 1, records: [{ result: 'failed' }] });
});

it('releases a cancelled lookup but charges a cancelled inference exactly once', async () => {
  const { cwd, handlers, send, chats } = await fixture();
  const show = handlers['/api/show'];
  const before = new AbortController();
  handlers['/api/show'] = res => { before.abort(); res.end(); };
  await expect(send(before.signal)).resolves.toMatchObject({ errorCode: 'CANCELLED', dispatched: false });
  expect(chats()).toHaveLength(0);
  expect(await usageReport(cwd)).toMatchObject({ today: 0, records: [] });
  handlers['/api/show'] = show;
  const after = new AbortController();
  handlers['/api/chat'] = res => { after.abort(); res.end(); };
  await expect(send(after.signal)).resolves.toMatchObject({ errorCode: 'CANCELLED', dispatched: true });
  await expect(send()).rejects.toBeInstanceOf(BudgetExceeded);
  expect(chats()).toHaveLength(1);
  expect(await usageReport(cwd)).toMatchObject({ today: 1, records: [{ result: 'cancelled' }] });
});

it('preserves reported tokens for a truncated reply and never retries it automatically', async () => {
  const { cwd, handlers, send, chats } = await fixture();
  handlers['/api/chat'] = res => res.end(JSON.stringify({ ...reply, done_reason: 'length' }));
  await expect(send()).resolves.toMatchObject({ errorCode: 'STREAM_INTERRUPTED', dispatched: true, tokens: 7 });
  await expect(send()).rejects.toBeInstanceOf(BudgetExceeded);
  expect(chats()).toHaveLength(1);
  expect(await usageReport(cwd)).toMatchObject({ today: 1, records: [{ result: 'failed', tokens: 7 }] });
});
