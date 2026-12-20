import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, executePlan, normalizePlan } from '../src/core/index.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

const title = '<h1>Title</h1>\n';
const subtitle = '<h2>Subtitle</h2>\n';
const page = 'index.html';

async function parallel(resolution: string, duplicate = false, manualReview = true, allowBlankEof = false) {
  const cwd = makeRepo();
  git(cwd, 'config', 'core.whitespace', allowBlankEof ? '-blank-at-eof' : 'blank-at-eof');
  const plan = normalizePlan({
    tasks: [
      { id: 'A', title: 'Title', type: 'frontend', instructions: 'Add a title' },
      { id: 'B', title: duplicate ? 'Title' : 'Subtitle', type: 'frontend', instructions: duplicate ? 'Add a title' : 'Add a subtitle' },
    ],
  }).plan!;
  const agent = new MockAdapter('claude', (prompt, opts) => {
    if (opts.usageTag?.kind === 'conflict') {
      writeFileSync(join(opts.cwd, page), resolution);
      git(opts.cwd, 'add', page);
    } else {
      writeFileSync(join(opts.cwd, page), duplicate || prompt.includes('你的任务：A「') ? title : subtitle);
    }
    return { text: 'saved' };
  });
  const run = await executePlan(plan, {
    cwd,
    config: ConfigSchema.parse({ concurrency: 2 }),
    available: new Set(['claude']),
    adapters: { claude: agent },
    manualReview,
  });
  return { cwd, agent, run };
}

it.each([
  { resolution: title, lost: 'B', kept: 'A', missing: subtitle },
  { resolution: subtitle, lost: 'A', kept: 'B', missing: title },
])('holds $lost when the resolver keeps only $kept, even if the page passes static checks', async ({ resolution, lost, kept, missing }) => {
  const { cwd, run } = await parallel(resolution);
  const d = run.delivery!;
  const held = run.results.find((r) => r.task.id === lost)!;
  expect(held).toMatchObject({ status: 'held', ok: false, error: expect.stringContaining('复核') });
  expect(run.results.find((r) => r.task.id === kept)).toMatchObject({ status: 'done', ok: true });
  expect(git(cwd, 'show', held.keptBranch + ':' + page)).toBe(missing.trim());
  expect(readFileSync(join(held.keptWorktree!, page), 'utf8')).toBe(missing);
  expect(readFileSync(join(d.candidateDir!, page), 'utf8')).toBe(resolution);
  expect(d).toMatchObject({ outcome: 'pending', published: false, reviewTaskIds: [lost], comparison: { incomplete: true } });
  expect(d.verification.status).toBe('unverified');
  expect(d.verification.checks).toContainEqual(expect.objectContaining({ name: '静态入口与本地资源', state: 'passed' }));
  expect(d.verification.checks).toContainEqual(expect.objectContaining({ name: '任务成果复核', state: 'skipped' }));
}, 20000);

it.each([
  { resolution: title, lost: 'B' },
  { resolution: title + '<!-- formatting -->\n', lost: 'B' },
  { resolution: title.trimEnd() + '<!-- inline -->\n', lost: 'B' },
  { resolution: subtitle + '\n', lost: 'A' },
  { resolution: subtitle + '<!-- formatting -->\n', lost: 'A' },
  { resolution: '<h1 class="title">Title</h1>\n', lost: 'B' },
  { resolution: '<h2 class="subtitle">Subtitle</h2>\n', lost: 'A' },
  { resolution: title + '<!-- <h2>Subtitle</h2> -->\n', lost: 'B' },
])('blocks publication when $resolution drops task $lost', async ({ resolution, lost }) => {
  const { cwd, run } = await parallel(resolution, false, false);
  expect(run.delivery).toMatchObject({ published: false, reviewTaskIds: [lost] });
  const held = run.results.find((r) => r.task.id === lost)!;
  expect(held).toMatchObject({ status: 'held', ok: false });
  expect(readFileSync(join(held.keptWorktree!, page), 'utf8')).toBe(lost === 'A' ? title : subtitle);
  if (resolution === subtitle + '\n') {
    const rejected = run.results.find((r) => r.task.id === 'B')!;
    expect(rejected.status).toBe('merge-failed');
    expect(rejected.mergedRange).toBeUndefined();
    expect(readFileSync(join(rejected.keptWorktree!, page), 'utf8')).toBe(subtitle);
  }
  expect(existsSync(join(cwd, page))).toBe(false);
  expect(git(cwd, 'rev-parse', 'HEAD')).toBe(run.startSha);
}, 20000);

it('holds both tasks if a replacement page has no evidence from either task', async () => {
  const { cwd, run } = await parallel('<main></main>\n', false, false);
  expect(run.delivery?.published).toBe(false);
  expect(run.delivery?.reviewTaskIds?.slice().sort()).toEqual(['A', 'B']);
  for (const task of run.results) {
    expect(task).toMatchObject({ status: 'held', ok: false });
    expect(readFileSync(join(task.keptWorktree!, page), 'utf8')).toBe(task.task.id === 'A' ? title : subtitle);
  }
  expect(git(cwd, 'rev-parse', 'HEAD')).toBe(run.startSha);
  expect(existsSync(join(cwd, page))).toBe(false);
}, 20000);

it('also holds the earlier task if Git accepts a blank line at EOF', async () => {
  const { cwd, run } = await parallel(subtitle + '\n', false, false, true);
  expect(run.delivery).toMatchObject({ published: false, reviewTaskIds: ['A'] });
  expect(run.results.find((r) => r.task.id === 'B')?.mergedRange).toBeDefined();
  expect(git(cwd, 'rev-parse', 'HEAD')).toBe(run.startSha);
  expect(existsSync(join(cwd, page))).toBe(false);
}, 20000);

it('accepts the same file content already supplied by the first parallel task', async () => {
  const { cwd, run, agent } = await parallel('', true, false);
  expect(agent.calls).toHaveLength(2);
  expect(run.results.map((r) => r.status)).toEqual(['done', 'done']);
  expect(run.delivery?.reviewTaskIds).toBeUndefined();
  expect(run.ok, run.delivery?.error).toBe(true);
  expect(readFileSync(join(cwd, page), 'utf8')).toBe(title);
  expect(git(cwd, 'branch', '--list', 'agent-hub/*')).toBe('');
}, 20000);

it.each([title + subtitle, title.trimEnd() + subtitle])('accepts both contributions in %s', async (resolution) => {
  const { cwd, run } = await parallel(resolution, false, false);
  expect(run.results.map((r) => r.status)).toEqual(['done', 'done']);
  expect(run.ok, run.delivery?.error).toBe(true);
  expect(readFileSync(join(cwd, page), 'utf8')).toBe(resolution);
}, 20000);
