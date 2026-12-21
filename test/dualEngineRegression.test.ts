import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdapters } from '../src/core/adapters/index.js';
import { loadConfig, saveTeam } from '../src/core/config.js';
import { saveLocalChoice } from '../src/core/connections.js';
import { createTurn } from '../src/core/engine/dispatch.js';
import { revokeEngine } from '../src/core/engine/grants.js';
import { verifyEngine } from '../src/core/engine/verification.js';
import { executePlan, type ExecuteOptions } from '../src/core/executor.js';
import type { Approve } from '../src/core/permissions.js';
import { decideReview } from '../src/core/review.js';
import type { Plan } from '../src/core/types.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { fakeBin, git, makeRepo, tempDir } from './helpers.js';

// Only the Codex binary and Ollama service are doubles. Real requests, tool
// grants, Git candidates, validation and metering all share one project.
const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const plan: Plan = {
  goal: 'Prepare two ledgers',
  summary: 'Prepare a separate ledger per member',
  tasks: [
    { id: 'cli', type: 'backend', title: 'Native', instructions: 'Write native.json', dependsOn: [] },
    { id: 'local', type: 'data', title: 'Local', instructions: 'Write local.json', dependsOn: [] },
  ],
};
const text = (content: string) => ({ role: 'assistant', content });
const tool = (name: string, args: object) => ({
  ...text(''),
  tool_calls: [{ function: { name, arguments: args } }],
});

async function fixture(broken: 'codex' | 'ollama' | 'quota' | 'neither') {
  const home = tempDir();
  const cwd = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  cleanup.push(() => {
    revokeEngine(cwd, 'ollama');
    for (const dir of [cwd, home]) rmSync(dir, { recursive: true, force: true });
  });
  // A passing static entry ensures a complete report is required on recheck.
  writeFileSync(join(cwd, 'index.html'), '<main>Ledger</main>');
  if (broken === 'codex') {
    git(cwd, 'add', 'index.html');
    git(cwd, 'commit', '-m', 'prepare entry for clean worktree');
  }
  const model = 'independent-ledger:8b';
  const calls: string[] = [];
  const metadata: Record<string, object> = {
    '/api/tags': { models: [{ name: model, size: 1234, digest: 'a'.repeat(64), details: { format: 'gguf' } }] },
    '/api/show': {
      model_info: { 'general.architecture': 'fixture' },
      capabilities: ['completion', 'tools'],
      streaming: false,
    },
    '/api/ps': { models: [] },
  };
  function respond(body: { tools: { function: { name: string } }[]; messages: { role: string; content: string }[] }) {
    const last = body.messages.at(-1)!;
    if (body.tools[0].function.name === 'hub_probe') {
      calls.push('probe');
      return last.role === 'tool'
        ? text(JSON.parse(last.content).receipt)
        : tool('hub_probe', { nonce: last.content.match(/nonce "([^"]+)"/)![1] });
    }
    const repairing = body.messages.some((m) => m.role === 'user' && m.content.includes('自动修复'));
    calls.push(repairing ? 'repair' : 'task');
    const count = body.messages.filter((m) => m.role === 'tool').length;
    const path = 'local.json';
    if (!count && !repairing) return tool('create_file', { path, content: broken === 'ollama' ? '[' : '[]' });
    if (!count) return tool('read_file', { path });
    if (repairing && count === 1) return tool('edit_file', { path, oldText: '[', newText: '[]' });
    return text('Saved local.json');
  }
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const data of req) raw += data;
    if (metadata[req.url!]) return res.end(JSON.stringify(metadata[req.url!]));
    if (req.url !== '/api/chat') return res.writeHead(404).end();
    try {
      const message = respond(JSON.parse(raw));
      res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 3 }));
    } catch {
      res.writeHead(400).end();
    }
  });
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing local fixture');
  saveLocalChoice({ provider: 'ollama', model, port: address.port });
  saveTeam(cwd, { enabledAgents: ['codex', 'ollama'], lead: 'codex', review: false, routing: { data: 'ollama' } });
  await verifyEngine(
    cwd,
    'ollama',
    async () => true,
    createTurn,
    () => {},
  );
  const config = loadConfig(cwd);
  if (broken === 'codex' || broken === 'ollama')
    config.verification.repairAgent = broken === 'ollama' ? 'codex' : 'ollama';
  config.agents.codex.bin = fakeBin(
    home,
    'codex',
    `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.at(-1) === '-') fs.readFileSync(0, 'utf8');
    if (args[0] !== 'exec' || args[args.indexOf('--sandbox')+1] !== 'workspace-write') process.exit(1);
    if (${broken === 'quota'}) { console.error('HTTP 429'); process.exit(1); }
    fs.writeFileSync('native.json', ${broken === 'codex'} && !fs.existsSync('native.json') ? '{' : '{}');
    fs.writeFileSync(args[args.indexOf('-o') + 1], 'Saved native.json');
    console.log(JSON.stringify({ type: 'turn.completed', usage: { total_tokens: 11 } }));
  `,
  );
  const opts: ExecuteOptions = {
    cwd,
    config,
    available: new Set(config.enabledAgents),
    adapters: meteredAdapters(cwd, createAdapters(config)),
    manualReview: true,
    isolation: broken === 'codex' ? 'worktree' : 'snapshot',
  };
  const run = (approve: Approve = async () => true) =>
    executePlan(plan, { ...opts, permissions: { mode: 'ask', approve } });
  return { run, opts, cwd, calls };
}

it.each(['codex', 'ollama'] as const)(
  'keeps the %s repair with its owner despite the other preferred engine',
  async (broken) => {
    const { cwd, run, calls } = await fixture(broken);
    const result = await run();
    expect(result.results.map((t) => [t.agent, t.status])).toEqual([
      ['codex', 'done'],
      ['ollama', 'done'],
    ]);
    const delivery = result.delivery!;
    expect(delivery.verification).toMatchObject({ status: 'passed', repairs: [{ agent: broken }] });
    expect(delivery.outcome).toBe('pending');
    const usage = await usageReport(cwd);
    expect(usage.today).toBe(broken === 'codex' ? 6 : 8);
    expect(usage.records.filter((r) => r.kind === 'repair').map((r) => r.agent)).toEqual(
      broken === 'codex' ? ['codex'] : ['ollama', 'ollama', 'ollama'],
    );
    expect(
      usage.records
        .filter((r) => r.kind === 'task')
        .map((r) => [r.agent, r.tokens])
        .sort(),
    ).toEqual([
      ['codex', 11],
      ['ollama', 8],
      ['ollama', 8],
    ]);
    expect(calls.filter((c) => c === 'repair')).toHaveLength(broken === 'codex' ? 0 : 3);
    const head = delivery.comparison!.head;
    const files = ['native.json', 'local.json'].map((f) => join(cwd, f));
    expect(files.some((f) => existsSync(f))).toBe(false);
    await decideReview(cwd, result.runId, head, 'accept');
    expect(files.map((f) => readFileSync(f, 'utf8'))).toEqual(['{}', '[]']);
    await decideReview(cwd, result.runId, head, 'undo');
    expect(files.some((f) => existsSync(f))).toBe(false);
    expect(readFileSync(join(cwd, 'index.html'), 'utf8')).toBe('<main>Ledger</main>');
  },
  30000,
);

it('stops repair immediately after a denied Hub edit, even with another repair round available', async () => {
  const { run, cwd, calls } = await fixture('ollama');
  // The initial create and the repair read are approved. Deny the following edit.
  let toolApprovals = 0;
  const result = await run(async (request) => request.kind !== 'tool' || ++toolApprovals < 3);
  expect(toolApprovals).toBe(3);
  expect(result.delivery!.verification.status).toBe('failed');
  expect(calls).toEqual(['probe', 'probe', 'task', 'task', 'repair', 'repair']);
  expect((await usageReport(cwd)).today).toBe(7);
  expect(result.delivery!.verification.repairs).toHaveLength(1);
  expect(existsSync(join(cwd, 'local.json'))).toBe(false);
}, 30000);

it('stops a Hub repair mid-loop at the shared daily limit without retrying through the native engine', async () => {
  const { cwd, run, calls } = await fixture('ollama');
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 6 });
  const result = await run();
  expect(calls).toEqual(['probe', 'probe', 'task', 'task', 'repair']);
  const usage = await usageReport(cwd);
  expect(usage.today).toBe(6);
  expect(usage.records.filter((r) => r.kind === 'repair')).toMatchObject([{ agent: 'ollama', tokens: 8 }]);
  expect(result.delivery).toMatchObject({
    published: false,
    verification: { status: 'failed', repairs: [{ agent: 'ollama', error: expect.stringContaining('预算') }] },
  });
  expect(existsSync(join(cwd, 'local.json'))).toBe(false);
}, 30000);

it('respects an explicit native override through a 429 even when its saved default is Hub', async () => {
  const { cwd, calls, opts } = await fixture('quota');
  const result = await executePlan(
    { ...plan, tasks: [plan.tasks[1]] },
    {
      ...opts,
      overrides: { local: 'codex' },
      permissions: { mode: 'auto' },
    },
  );
  expect(result.results).toMatchObject([{ status: 'failed', agent: 'codex', error: expect.stringContaining('429') }]);
  expect(result.results[0].handoffHistory).toBeUndefined();
  expect(calls).toEqual(['probe', 'probe']);
  expect((await usageReport(cwd)).today).toBe(3);
}, 30000);

it('cannot continue an isolated Hub job after revocation at the file approval while the native job still completes', async () => {
  const { cwd, calls, run } = await fixture('neither');
  const result = await run(async (request) => {
    if (request.kind === 'tool') revokeEngine(cwd, 'ollama');
    return true;
  });
  expect(result.results.map((t) => [t.agent, t.status])).toEqual([
    ['codex', 'done'],
    ['ollama', 'failed'],
  ]);
  expect(calls).toEqual(['probe', 'probe', 'task']);
  expect((await usageReport(cwd)).today).toBe(4);
  expect(result.delivery!.comparison?.incomplete).toBe(true);
  expect(result.delivery!.verification.files).toEqual(['native.json']);
  expect(existsSync(join(cwd, 'local.json'))).toBe(false);
  expect(loadConfig(cwd).hubWorkers).toBeUndefined();
}, 30000);

it('rejects the old plan recipient when its key changes during approval, without dispatching a task to another endpoint', async () => {
  const { cwd, opts, calls, run } = await fixture('neither');
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://ledger.invalid/v1');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'independent-ledger');
  vi.stubEnv('AGENT_HUB_API_KEY', 'fixture-before');
  saveTeam(cwd, {
    enabledAgents: ['codex', 'compatible'],
    lead: 'codex',
    review: false,
    routing: { data: 'compatible' },
  });
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const last = body.messages.at(-1);
    if (body.tools[0].function.name !== 'hub_probe') throw Error('unexpected task dispatch');
    const nonce = last.content.match(/nonce "([^"]+)"/)?.[1];
    const message = nonce
      ? {
          ...text(''),
          tool_calls: [
            { id: 'probe-1', type: 'function', function: { name: 'hub_probe', arguments: JSON.stringify({ nonce }) } },
          ],
        }
      : text(JSON.parse(last.content).receipt);
    return Response.json({ choices: [{ message, finish_reason: nonce ? 'tool_calls' : 'stop' }] });
  });
  vi.stubGlobal('fetch', send);
  await verifyEngine(
    cwd,
    'compatible',
    async () => true,
    createTurn,
    () => {},
  );
  const config = loadConfig(cwd);
  config.agents.codex.bin = opts.config.agents.codex.bin;
  opts.config = config;
  opts.adapters = meteredAdapters(cwd, createAdapters(config));
  opts.available = new Set(config.enabledAgents);
  expect(config.hubWorkers).toEqual(['compatible']);
  const result = await run(async (request) => {
    if (request.kind === 'worker' && request.agent === 'compatible') vi.stubEnv('AGENT_HUB_API_KEY', 'fixture-after');
    return true;
  });
  expect(result.results.map((t) => [t.agent, t.status])).toEqual([
    ['codex', 'done'],
    ['compatible', 'failed'],
  ]);
  expect(loadConfig(cwd).hubWorkers).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(2);
  expect(calls).toEqual(['probe', 'probe']);
  expect((await usageReport(cwd)).records.filter((r) => r.kind === 'task')).toMatchObject([
    { agent: 'codex', tokens: 11 },
  ]);
  expect(result.delivery?.verification.files).toEqual(['native.json']);
}, 30000);
