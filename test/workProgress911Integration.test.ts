import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import type { CoordinationGrant } from '../desktop/src/shared/coordination.js';
import { CodexAdapter, GeminiAdapter } from '../src/core/adapters/index.js';
import { ConfigSchema } from '../src/core/config.js';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import { Hub } from '../src/core/hub.js';
import { usageReport } from '../src/core/usageStore.js';
import { fakeBin, git, makeRepo, tempDir } from './helpers.js';

type Member = 'gemini' | 'codex';
let dir: string, home: string, center: WorkCenter, projects: ProjectSessions;
let member: Member, projectKey: string, fingerprint: string;
let approve: () => Promise<boolean>;

// The fixture stays completely silent until explicitly released. Each signal
// lives outside the watched checkout, never in the project or candidate.
const cli = String.raw`
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), codex = args[0] === 'exec';
const send = value => console.log(JSON.stringify(value));
if (args[0] === '--version') { console.log(member === 'codex' ? 'codex-cli 0.179.0' : '1.6.4'); return; }
if (args[0] === 'login') return;
if (args[0] === 'auth') { console.log('Logged in'); return; }
const flag = name => path.join(home, name);
const wait = name => new Promise(resolve => {
    const poll = setInterval(() => {
      if (fs.existsSync(flag(name))) { clearInterval(poll); resolve(); }
    }, 15);
});
const safety = setTimeout(() => process.exit(3), 30000);
(async () => {
  fs.writeFileSync(flag('started'), JSON.stringify({ args, cwd: process.cwd() }));
  await wait('output');
  // Unstructured text cannot pass as a tool event.
  console.error('exec\nfile update\nprivate-output');
  if (codex) {
    send({ type: 'thread.started', thread_id: thread });
    send({ type: 'turn.started' });
    send({ type: 'item.started', item: { type: 'unknown-tool', text: 'private-args' } });
  }
  await wait('file');
  fs.writeFileSync('private-temporary.txt', 'private-text');
  await wait('tool');
  if (codex) send({ type: 'item.started', item: { type: 'command_execution', command: 'private-command' } });
  await wait('finish');
  fs.unlinkSync('private-temporary.txt');
  fs.writeFileSync('feature.txt','done');
  const usage = { input_tokens: 21, output_tokens: 8 };
  if (codex) {
    fs.writeFileSync(args[args.indexOf('-o') + 1], 'done');
    send({ type: 'turn.completed', usage });
  } else send({ status: 'SUCCESS', response: 'done', conversation_id: thread, usage });
  clearTimeout(safety);
})();
`;
const list = () => center.command(dir, { type: 'list' });
const latest = () => list().sessions[0].rounds.at(-1)!;
const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20000, interval: 50 });
const release = (name: string) => writeFileSync(join(home, name), '');
function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}
beforeEach(() => {
  home = tempDir('hub-live-cli-');
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  approve = async () => true;
});
afterEach(async () => {
  try {
    center?.stopAllCoordinations();
    projects?.stopAll();
    if (projects) await until(() => expect(projects.hasWorkSession(dir) || center.isCoordinating(dir)).toBe(false));
  } finally {
    vi.unstubAllEnvs();
    for (const path of [home, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function open(id: Member, ask = false) {
  member = id;
  const bin = fakeBin(home, member, 'const [member, home, thread] = ' + JSON.stringify([id, home, randomUUID()]) + ';\n' + cli);
  const raw = { lead: member, enabledAgents: [member], review: false, agents: { [member]: { bin } } };
  writeFileSync(join(home, 'config.json'), JSON.stringify(raw));
  const { agents } = ConfigSchema.parse(raw);
  const adapter = id === 'gemini' ? new GeminiAdapter(agents.gemini) : new CodexAdapter(agents.codex);
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { [member]: adapter } }),
    async (_dir, request) => request.kind === 'worker' ? approve() : true,
  );
  await projects.open(dir);
  await projects.setPermissionMode(dir, ask ? 'ask' : 'auto');
  center = new WorkCenter(projects, async () => true);
  const state = list();
  projectKey = state.projectKey;
  fingerprint = state.members.find(m => m.id === member)!.fingerprint;
}
function run() {
  const id = center.command(dir, { type: 'create', member, projectKey, fingerprint }).sessions[0].id;
  center.command(dir, { type: 'run', id, projectKey, fingerprint, text: 'write' });
  return id;
}
async function coordinate() {
  const grant: CoordinationGrant = {
    id: randomUUID(), projectKey, revision: '1'.repeat(64), messageId: randomUUID(),
    conversationId: projects.states[0].conversationId,
    base: git(dir, 'rev-parse', 'HEAD'), ref: 'refs/heads/main', goal: '更新',
    tasks: [{ taskId: 'A', title: '任务', member, fingerprint, label: 'Codex', prompt: 'write', reason: 'test' }],
    afterFirst: false, combine: false, minutes: 10, expiresAt: Date.now() + 600000, callLimit: 1,
  };
  await center.startCoordination(dir, grant, { validate: async () => {}, claim: () => {} });
  return () => center.coordinationStatus(dir, grant.id);
}
const finish = () => until(() => expect(projects.hasWorkSession(dir) || center.isCoordinating(dir)).toBe(false));

it.each(['gemini', 'codex'] as const)(
  'shows silent %s startup, output, and checkout activity without leaking bytes, tools or transient paths',
  async (id) => {
    await open(id);
    const block = gate();
    const held = withConsultationSlot(projectKey, id, new AbortController().signal, () => {}, () => block.wait);
    let status: Awaited<ReturnType<typeof coordinate>> | undefined;
    try {
      if (id === 'gemini') run();
      else status = await coordinate();
      await until(() => expect(latest()).toMatchObject({ phase: 'waiting', live: { stage: 'queued' } }));
      expect(center.searchStatus(dir, list().sessions[0].id)).toBe('queued');
      expect(latest().message).toMatch(/正在咨询/);
      expect(existsSync(join(home, 'started'))).toBe(false);
      expect((await usageReport(dir)).records).toHaveLength(0);
      if (status) expect((await status()).tasks[0].round?.live?.stage).toBe('queued');
    } finally {
      block.open();
      await held;
    }
    await until(() => {
      expect(existsSync(join(home, 'started'))).toBe(true);
      expect(latest()).toMatchObject({ phase: 'running', live: { stage: 'executing' } });
    });
    const { cwd, args } = JSON.parse(readFileSync(join(home, 'started'), 'utf8'));
    expect(cwd).not.toBe(dir);
    expect(args).toEqual(expect.arrayContaining(id === 'codex' ? ['--sandbox', 'workspace-write'] : ['--sandbox', '--mode', 'auto']));
    const initial = latest().live!;
    expect(initial.lastOutputAt).toBeUndefined();
    expect(initial.lastFileAt).toBeUndefined();
    expect(latest().lastToolAt).toBeUndefined();
    expect(latest().message).toBe('原生成员进程已启动');
    expect(center.progress()[dir].message).toBe('原生成员进程已启动');
    if (status) expect((await status()).tasks[0]).toMatchObject({
      phase: 'running', message: '原生成员进程已启动', round: { live: { stage: 'executing', since: initial.since } },
    });
    release('output');
    await until(() => expect(latest().live?.lastOutputAt).toBeTypeOf('number'));
    expect(latest().live?.since).toBe(initial.since);
    expect(latest().lastToolAt).toBeUndefined();
    expect(latest().message).toBe('已收到成员输出');
    release('file');
    await until(() => expect(latest().live?.lastFileAt).toBeTypeOf('number'));
    expect(latest().message).toBe('工作目录有文件活动');
    expect(latest().files).toEqual([]);
    expect(latest().lastToolAt).toBeUndefined();
    expect(JSON.stringify(list())).not.toMatch(/private-|file update/);
    const session = list().sessions[0];
    center.command(dir, { type: 'draft', id: session.id, projectKey, text: 'future' });
    const saved = readFileSync(join(workspacePaths(dir).workSessions, session.id + '.json'), 'utf8');
    expect(saved).not.toMatch(/"live":|private-|lastFileAt|lastOutputAt/);
    release('tool');
    if (id === 'codex') {
      await until(() => expect(latest().lastToolAt).toBeTypeOf('number'));
      expect(latest().message).toBe('执行命令');
      expect(JSON.stringify(await status!())).not.toContain('private-');
    }
    release('finish');
    await finish();
    const result = latest();
    expect(result, result.message).toMatchObject({ phase: 'pending', files: ['feature.txt'], calls: 1, tokens: 29 });
    expect(result.live).toBeUndefined();
    expect(result.activity).toEqual(expect.arrayContaining(['成员已返回，正在整理改动', '核对改动与检查结果']));
    expect(JSON.stringify(result)).not.toContain('private-');
    expect((await usageReport(dir)).records).toHaveLength(1);
    if (status) expect((await status()).phase).toBe('completed');
  },
);

it('keeps an outstanding permission separate from queueing and execution, with no reservation after denial', async () => {
  await open('gemini', true);
  const permission = gate();
  approve = async () => { await permission.wait; return false; };
  try {
    run();
    await until(() => expect(latest()).toMatchObject({ awaitingApproval: true, live: { stage: 'preparing' } }));
    expect(latest().message).toBe('等待你批准本次执行');
    expect(latest().activity).not.toContain('等待成员执行');
    expect(existsSync(join(home, 'started'))).toBe(false);
  } finally {
    permission.open();
  }
  await finish();
  expect(latest()).toMatchObject({ phase: 'stopped', calls: 0 });
  expect(latest().live).toBeUndefined();
  expect((await usageReport(dir)).records).toHaveLength(0);
});

it('stops a silent CLI and retires the observer without refunding a real dispatch', async () => {
  await open('codex');
  const id = run();
  await until(() => expect(latest().live?.stage).toBe('executing'));
  expect(latest().activity).not.toContain('等待成员执行');
  center.command(dir, { type: 'stop', projectKey, id, requestId: latest().id });
  await finish();
  expect(latest()).toMatchObject({ phase: 'stopped', calls: 1 });
  expect(latest().live).toBeUndefined();
  expect((await usageReport(dir)).records).toMatchObject([{ result: 'cancelled' }]);
});
