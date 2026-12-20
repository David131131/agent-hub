import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ClaudeAdapter,
  ConfigSchema,
  executePlan,
  type HubEvent,
  type Plan,
  type AgentRunOptions,
} from '../src/core/index.js';
import { guiGuard } from '../src/core/adapters/codex.js';
import { electronGuiScripts } from '../src/core/verification.js';
import { readProgress } from '../src/cli/progress.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());
const plan: Plan = {
  goal: 'test',
  summary: 'test',
  tasks: ['one', 'two'].map((id) => ({ id, title: id, type: 'backend', instructions: 'write', dependsOn: [] })),
};
async function serial(worker: (id: string, opts: AgentRunOptions) => void, events: HubEvent[]) {
  const agent = (id: 'claude' | 'codex' | 'gemini') =>
    new MockAdapter(id, (prompt, opts) => {
      const task = /你的任务：(\w+)/.exec(prompt)![1];
      writeFileSync(join(opts.cwd, task + '.txt'), task);
      worker(task, opts);
      return { text: 'done' };
    });
  return executePlan(plan, {
    cwd: tempDir(),
    config: ConfigSchema.parse({ review: false }),
    isolation: 'in-place',
    available: new Set(['claude', 'codex', 'gemini']),
    adapters: { claude: agent('claude'), codex: agent('codex'), gemini: agent('gemini') },
    onEvent: (event) => events.push(event),
  });
}
it('reports each serial result once and checkpoints before starting the next task in the same batch', async () => {
  const events: HubEvent[] = [];
  let during;
  const result = await serial((id) => {
    if (id === 'two') during = readProgress();
  }, events);
  expect(result.ok).toBe(true);
  expect(events.filter((e) => e.type === 'task-start' || e.type === 'task-done').map((e) => e.type)).toEqual([
    'task-start',
    'task-done',
    'task-start',
    'task-done',
  ]);
  expect(during).toMatchObject({ finished: false, tasks: [{ state: '已完成' }, { state: '已启动，等待结果' }] });
  expect(readProgress()).toMatchObject({ finished: true, tasks: [{ state: '已完成' }, { state: '已完成' }] });
  expect(events.some((e) => e.type === 'task-prepared')).toBe(false);
});
it('labels older uncommitted responses separately from verified results and follows handoffs', () => {
  const id = '20260101-120000-abcd',
    dir = join(process.env.AGENT_HUB_HOME!, 'runs', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ plan, cwd: dir }));
  writeFileSync(
    join(dir, 'checkpoint.json'),
    JSON.stringify({ runId: id, pid: process.pid, results: [], mode: 'in-place' }),
  );
  const previous = '\n## Final message (codex)\nquota\n## Handoff: codex ';
  writeFileSync(join(dir, 'one-claude.log'), '\n## Final message (claude)\ndone\n' + 'a'.repeat(70000));
  // Split the UTF-8 arrow across reads, then push the handoff out of the last 64 KiB.
  writeFileSync(join(dir, 'two-codex.log'), previous.padStart(65535) + '→ gemini\n' + 'b'.repeat(150000));
  expect(readProgress(id).tasks).toMatchObject([
    { state: '已返回，待确认' },
    { agent: 'gemini', state: '已启动，等待结果' },
  ]);
  expect(() => readProgress('../' + id)).toThrow();
});
it('warns once when Electron aborts across output chunks and flags pending verification', async () => {
  const events: HubEvent[] = [];
  const run = await serial((id, opts) => {
    if (id !== 'one') return;
    for (let i = 0; i < 2; i++) {
      opts.onOutput?.('/path/Electron.app/Contents/MacOS/Elec', 'stderr');
      opts.onOutput?.('tron exited with signal SIGABRT\n', 'stderr');
    }
  }, events);
  expect(events.filter((e) => e.type === 'warn' && e.message.includes('Electron'))).toHaveLength(1);
  expect(run.delivery?.verification.checks).toContainEqual(
    expect.objectContaining({ name: 'one · Electron 界面测试', state: 'skipped' }),
  );
  expect(run.delivery?.verification.status).toBe('unverified');
});
it('streams only public Claude activity and the final result, including a split line', async () => {
  const cwd = tempDir(),
    out: string[] = [];
  const bin = fakeBin(
    cwd,
    'claude',
    `
 if(!process.argv.includes('stream-json')||!process.argv.includes('--verbose'))process.exit(1);
 console.log(JSON.stringify({type:'system',subtype:'init',secret:'private-test'}));
 console.log(JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'private-test'},{type:'tool_use',name:'Edit',input:{text:'private-test'}}]}}));
 const result=JSON.stringify({type:'result',result:'finished',session_id:'session',total_cost_usd:0.1});
 process.stdout.write(result.slice(0,12));
 setTimeout(()=>process.stdout.write(result.slice(12)),25);
 `,
  );
  const claude = new ClaudeAdapter({ ...ConfigSchema.parse({}).agents.claude, bin });
  const tools: string[] = [];
  const res = await claude.run('task', {
    cwd, mode: 'worker',
    onOutput: (s, _source, action) => {
      out.push(s);
      if (action) tools.push(action);
    },
  });
  expect(tools).toEqual(['modify']);
  expect(res).toMatchObject({ ok: true, text: 'finished', sessionId: 'session', costUsd: 0.1 });
  expect(out.join('')).toContain('修改文件');
  expect(out.join('') + res.stdout).not.toContain('private-test');
});
it('guards the two npm GUI launches without running Electron, rewriting project files or blocking other scripts', () => {
  const cwd = tempDir(),
    dir = tempDir();
  const scripts = {
    smoke: 'electron . --smoke-test',
    'test:mobile': 'electron . --mobile-test',
    compile: 'electron-builder --mac',
    unit: 'node -e "console.log(42)"',
    data: 'ELECTRON_RUN_AS_NODE=1 electron .',
    docs: 'echo electron .',
  };
  const pkg = JSON.stringify({ name: 'stub', version: '1.0.0', scripts });
  writeFileSync(join(cwd, 'package.json'), pkg);
  expect(electronGuiScripts(cwd, 'darwin')).toEqual(['smoke', 'test:mobile']);
  expect(guiGuard(cwd, dir, 'linux')).toBeUndefined();
  const bin = join(cwd, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  fakeBin(bin, 'electron', `require('node:fs').writeFileSync('unexpected','launched');`);
  // A developer's own npm defaults should not affect the fixture.
  vi.stubEnv('NPM_CONFIG_USERCONFIG', join(dir, 'fake-userconfig'));
  vi.stubEnv('npm_config_script_shell', undefined);
  vi.stubEnv('NPM_CONFIG_SCRIPT_SHELL', undefined);
  const env = guiGuard(cwd, dir, 'darwin')!;
  const run = (script: string) => spawnSync('npm', ['run', script], { cwd, encoding: 'utf8', env });
  for (const name of ['smoke', 'test:mobile']) {
    const r = run(name);
    expect(r.status).toBe(78);
    expect(r.stderr).toContain('Electron GUI check deferred');
  }
  expect(run('unit').stdout).toContain('42');
  expect(existsSync(env.AGENT_HUB_GUI_NOTICE)).toBe(true);
  expect(existsSync(join(cwd, 'unexpected'))).toBe(false);
  expect(readFileSync(join(cwd, 'package.json'), 'utf8')).toBe(pkg);
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ scripts: { ...scripts, 'test:bank': 'electron . --bank-test' } }),
  );
  expect(run('test:bank').status).toBe(78);
  expect(existsSync(join(cwd, 'unexpected'))).toBe(false);
  writeFileSync(join(cwd, '.npmrc'), 'script-shell=/bin/zsh\n');
  expect(guiGuard(cwd, tempDir(), 'darwin')).toBeUndefined();
});
