import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Hub, type Plan } from '../src/core/index.js';
import { loadConfig } from '../src/core/config.js';
import { pageArgs } from '../src/core/validation916/mcp.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { makeRepo, tempDir, MockAdapter } from './helpers.js';
import type { CoordinationSetup, CoordinationRecord, CoordinationAction } from '../desktop/src/shared/coordination.js';

const clean: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const run of clean.splice(0).reverse()) await run();
  vi.unstubAllEnvs();
});
async function probe(override: string) {
  const [, , path, secret] = JSON.parse(override.match(/,args=(\[.*\]),cwd=/)![1]);
  const socket = createConnection(path);
  try {
    await once(socket, 'connect');
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value!);
    const send = (method: string, id?: number, params?: object) =>
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    socket.write(secret + '\n');
    send('initialize', 1, { protocolVersion: '2025-06-18' });
    await next();
    send('notifications/initialized');
    send('tools/call', 2, { name: 'validate_page', arguments: {} });
    return (await next()).result;
  } finally {
    socket.destroy();
  }
}

function temp() {
  const home = tempDir(),
    dir = makeRepo();
  clean.push(() => {
    for (const p of [dir, home]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
  });
  vi.stubEnv('AGENT_HUB_HOME', home);
  return { dir, home };
}
it('does not inherit an opt-in from an untrusted repository', () => {
  const { dir } = temp();
  writeFileSync(join(dir, '.agent-hub.json'), JSON.stringify({ verification: { livePage: true } }));
  expect(loadConfig(dir).verification.livePage).toBeUndefined();
});
it
  .skipIf(process.platform !== 'darwin')
  .each(['on', 'off', 'native', 'economy', 'cancel', 'stale', 'delivery'] as const)(
  'leaves the project intact and scopes the provisional check independently of delivery · %s',
  async (mode) => {
    const { dir, home } = temp();
    const verification = {
      enabled: true,
      mode: mode === 'native' || mode === 'economy' ? mode : 'smart',
      livePage: mode !== 'off',
      maxRepairRounds: 0,
    };
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false, verification }),
    );
    const goal = '制作一个静态网页，新增 index.html，实现搜索和清空';
    const plan: Plan = {
      goal,
      summary: '搜索',
      tasks: [
        { id: 'a', title: '网页搜索', type: 'frontend', instructions: goal, acceptance: '检索正常', dependsOn: [] },
      ],
    };
    let receipt,
      notice = '',
      permission = '',
      changes = 0;
    const worker = new MockAdapter(
      'codex',
      async (prompt, opts) => {
        if (opts.mode !== 'worker') return { text: JSON.stringify({ reply: '已规划', plan }) };
        changes++;
        writeFileSync(join(opts.cwd, 'index.html'), '<html><body><h1>demo</h1></body></html>');
        const args = pageArgs(opts);
        notice = prompt;
        if (args.length) {
          if (mode === 'stale')
            writeFileSync(
              join(home, 'config.json'),
              JSON.stringify({
                lead: 'codex',
                enabledAgents: ['codex'],
                review: false,
                verification: { ...verification, livePage: false },
              }),
            );
          receipt = await probe(args[1]);
        }
        return { sessionId: randomUUID(), text: 'done', tokens: 8 };
      },
      { version: 'codex-cli 0.179.0' },
    );
    const projects = new ProjectSessions(
      () => {},
      (path) => Hub.open(path, { adapters: { codex: worker } }),
      async () => true,
    );
    await projects.open(dir);
    const work = new WorkCenter(projects, async () => {
      throw Error('unexpected second delegation');
    });
    projects.coordinating = (d) => work.isCoordinating(d);
    const approval = vi.fn(async (message: string) => {
      permission = message;
      return mode !== 'cancel';
    });
    const lead = new LeadCoordinator(projects, work, approval);
    const calls: string[] = [];
    lead.batchPage = async ({ sources }) => {
      calls.push(sources ? 'live' : 'delivery');
      if (sources) expect(Buffer.from(sources.get('index.html')!).toString()).toContain('demo');
      return [{ name: '页面验收 · 布局', state: !sources && mode === 'delivery' ? 'failed' : 'passed' }];
    };
    const idle = () => vi.waitFor(() => expect(work.isCoordinating(dir)).toBe(false), { timeout: 30000, interval: 50 });
    clean.push(async () => {
      work.stopAllCoordinations();
      projects.stopAll();
      await idle();
    });
    await projects.chat(dir, goal);
    const state = projects.states[0];
    const id = state.messages.at(-1)!.id;
    const act = (input: CoordinationAction) => lead.handle(dir, state.conversationId, id, input);
    const setup = (await act({ type: 'prepare' })) as CoordinationSetup;
    const start = act({ type: 'start', revision: setup.revision, choice: setup.suggested });
    if (mode === 'cancel') {
      await expect(start).rejects.toThrow(/取消/);
      expect(changes).toBe(0);
      expect(calls).toEqual([]);
      return;
    }
    const grant = ((await start) as CoordinationRecord).grant;
    await idle();
    const status = (await act({ type: 'status', id: grant.id })) as CoordinationRecord;
    const live = mode !== 'off' && mode !== 'native' && mode !== 'economy';
    expect(approval).toHaveBeenCalledTimes(1);
    expect(permission.includes('validate_page')).toBe(live);
    expect(notice.includes('validate_page'), status.tasks[0].round?.message).toBe(live);
    expect(changes).toBe(1);
    expect(existsSync(join(dir, 'index.html'))).toBe(false);
    if (mode === 'stale') {
      expect(receipt).toMatchObject({ isError: true });
      expect(calls).not.toContain('live');
      return;
    }
    if (live) expect(receipt).toMatchObject({ isError: false });
    expect(calls).toEqual(live ? ['live', 'delivery'] : ['delivery']);
    expect(status.calls).toBe(1);
    expect(status.tasks[0].round?.validation?.livePage?.runs).toBe(live ? 1 : undefined);
    if (mode === 'delivery') expect(status.tasks[0].round?.verification).toBe('failed');
    expect(JSON.stringify(status)).not.toMatch(/mcp_servers|\/agent-hub-page-/);
  },
  45000,
);
