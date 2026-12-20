import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigSchema, LeadSession, assignAgent, executePlan, hubHome, planWaves, previewAssignments, projectHistory, type PlannedTask,
} from '../src/core/index.js';
import { schedule, writeTargets } from '../src/core/scheduling.js';
import { groupPlanWaves } from '../desktop/src/shared/routing.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

const config = ConfigSchema.parse({ review: false });
const task = (id: string, instructions: string, dependsOn: string[] = []): PlannedTask =>
  ({ id, type: 'backend', title: id, instructions, dependsOn });
const a = task('a', '修改 README.md');
const b = task('b', 'Update ./README.md.');
const c = task('c', '修改 src/index.ts');
const plan = { goal: 'test', summary: '', tasks: [a, b, c] };
const available = new Set(['codex', 'claude'] as const);
beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => { vi.unstubAllEnvs(); });

it('limits a standalone cosmetic edit to a single task in the lead schema while preserving explicit collaboration', async () => {
  for (const [message, count] of [
    ['帮我把按钮改成蓝色', 1],
    ['Change the main button color to red', 1],
    ['把按钮改成蓝色，同时调整后台权限', 8],
    ['请 Claude 和 Codex 把标题改为示例', 8],
    ['把按钮改成蓝色，开会评审', 8],
    ['整理目录', 8],
  ] as const) {
    const agent = new MockAdapter('codex', () => ({ structured: { reply: 'ok', plan: null } }));
    const session = new LeadSession(agent, tempDir(), 'plan');
    await session.send(message);
    expect(agent.calls).toHaveLength(1);
    expect(agent.calls[0].opts.schema).toMatchObject({
      properties: { plan: { anyOf: [{ type: 'null' }, { properties: { tasks: { maxItems: count } } }] } },
    });
  }
});

it('shares batches across clients and never turns an ordering constraint into a dependency', () => {
  const before = JSON.stringify(plan);
  const { waves, collisions, priorWriters } = schedule(plan);
  expect(waves).toEqual([[a, c], [b]]);
  expect(collisions).toEqual(['README.md']);
  expect(priorWriters.get('b')).toEqual(new Set(['a']));
  expect(groupPlanWaves(plan)).toEqual(planWaves(plan));
  expect(planWaves(plan)).toEqual(waves);
  expect(JSON.stringify(plan)).toBe(before);
  expect(schedule({ ...plan, tasks: [{ ...b, dependsOn: ['a'] }, a] }).collisions).toEqual([]);
  expect(schedule({ ...plan, tasks: [a, task('r', '参考 README.md，修改 docs/page.md')] }).waves).toHaveLength(1);
});

it('recognizes Chinese, English and relative Windows paths, ignoring URLs and read-only references', () => {
  expect([...writeTargets(task('a', '在src/App.tsx 中添加标题，更新 “docs/首页.md”'))]).toEqual(['src/App.tsx', 'docs/首页.md']);
  expect([...writeTargets(task('b', 'Edit .\\src\\App.tsx and package.json.'))]).toEqual(['src/App.tsx', 'package.json']);
  expect([...writeTargets(task('r', 'Read README.md; do not edit lib.js; 修改 https://x.dev/a.ts ../x.ts /etc/test.conf'))]).toEqual([]);
});

it('starts the second writer from the merged first result even with lookahead enabled', async () => {
  const cwd = makeRepo();
  const observed: string[] = [];
  const run = await executePlan({ ...plan, tasks: [a, b] }, {
    cwd, config, available: new Set(['codex']), adaptive: false,
    permissions: { mode: 'ask', approve: async () => true, assist: async () => { throw new Error('unexpected request'); } },
    adapters: { codex: new MockAdapter('codex', (_, opts) => {
      const file = join(opts.cwd, 'README.md');
      observed.push(readFileSync(file, 'utf8'));
      appendFileSync(file, 'part ' + observed.length + '\n');
      return { text: 'updated' };
    }) },
  });
  expect(observed).toEqual(['# test\n', '# test\npart 1\n']);
  expect(run.ok).toBe(true);
  expect(readFileSync(join(cwd, 'README.md'), 'utf8')).toBe('# test\npart 1\npart 2\n');
});

it('uses median successful durations without retry or handoff time, and preserves explicit choices', async () => {
  const cwd = tempDir();
  const dir = join(hubHome(), 'runs', '01');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd }));
  const row = (agent: string, durationMs: number) => ({ task: a, agent, status: 'done', ok: true, durationMs });
  const results = [
    ...[3000, 4000, 6000, 7000].map(n => row('codex', n)),
    ...[100, 2600, 90000].map(n => row('claude', n)),
    { ...row('claude', 99999), retries: [{}] }, { ...row('claude', 99999), handoffHistory: [{}] },
  ];
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ results }));
  const history = await projectHistory(cwd);
  expect(history?.backend?.codex?.medianMs).toBe(5000);
  expect(history?.backend?.claude?.medianMs).toBe(2600);
  const selected = assignAgent(a, config, available, { history });
  expect(selected.agent).toBe('claude');
  expect(selected.reason).toContain('中位数');
  expect(previewAssignments([[a]], config, available, { history }).get('a')).toEqual(selected);
  expect(assignAgent(a, config, available, { history }, 'codex').agent).toBe('codex');
  expect(assignAgent(a, config, available, { history, active: { claude: 1 } }).agent).toBe('codex');
  expect(assignAgent(a, config, available, { history, remaining: { codex: 40 } }).agent).toBe('codex');
  expect(assignAgent({ ...a, agent: 'codex' }, { ...config, trustLeadAgentChoice: true }, available, { history }).agent).toBe('codex');
  for (const stats of [{ ok: 3, total: 4, medianMs: 100 }, { ok: 5, total: 5, medianMs: 3501 }, { ok: 2, total: 2 }]) {
    expect(assignAgent(a, config, available, { history: { backend: { ...history?.backend, claude: stats } } }).agent).toBe('codex');
  }
});
