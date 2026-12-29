import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { projectKey } from '../src/core/projectIdentity.js';
import { basename, join } from 'node:path';
import { tempDir } from './helpers.js';
import { getHistoricalRunDetail, listHistoricalRuns } from '../desktop/electron/runs.js';
import {
  knownProjectPaths, listProjects, recordRecentProject, registerProject, removeProjectEntry, updateProjectMeta,
} from '../desktop/electron/projects.js';

// Count reads at the filesystem boundary, including attempted reads of optional files.
const reads = vi.hoisted(() => ({ plans: 0, results: 0, state: 0, listings: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync(path: string, options: BufferEncoding) {
      if (typeof path === 'string') {
        if (path.endsWith('plan.json')) reads.plans++;
        if (path.endsWith('result.json')) reads.results++;
        if (path.endsWith('desktop.json')) reads.state++;
      }
      return fs.readFileSync(path, options);
    },
    readdirSync(path: string, options: { withFileTypes: true }) {
      if (typeof path === 'string' && basename(path) === 'runs') reads.listings++;
      return fs.readdirSync(path, options);
    },
  };
});

function resetReads() {
  reads.listings = reads.plans = reads.results = reads.state = 0;
}

let home: string, project: string, root: string;
beforeEach(() => {
  home = tempDir('agent-hub-history-');
  vi.stubEnv('AGENT_HUB_HOME', home);
  root = join(home, 'projects');
  project = join(home, 'external');
  mkdirSync(project);
  mkdirSync(root);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projectsDir: root }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const task = { id: 'test', type: 'testing', title: 'check', instructions: 'test', dependsOn: [] };
function sample(n: number, text = 'ok') {
  const id = '20261220-120000-' + n.toString(16).padStart(4, '0');
  const dir = join(home, 'runs', id);
  mkdirSync(dir, { recursive: true });
  const plan = { goal: 'test', summary: 'run ' + n, tasks: [task] };
  const result = { task, ok: true, agent: 'claude', status: 'done', assignReason: 'routing', durationMs: 5, filesChanged: [], text };
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd: project, plan }));
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ runId: id, mode: 'worktree', ok: true, results: [result], logDir: dir }));
  return { id, dir };
}

describe('desktop history and project lists', () => {
  it('keeps both project lists stable through opening and loading history until a reply arrives', async () => {
    const other = join(root, 'alpha');
    mkdirSync(other);
    sample(1);
    expect(registerProject(project)).toBeUndefined();
    const paths = async () => (await listProjects(listHistoricalRuns(), 'metadata')).map(p => p.path);
    expect((await listProjects([], 'index')).map(p => p.path)).toEqual([other, project]);
    expect(await paths()).toEqual([other, project]);
    recordRecentProject(project);
    const stamp = registerProject(project);
    expect(stamp).toBeTruthy();
    expect(await paths()).toEqual([project, other]);
    registerProject(other);
    expect(await paths()).toEqual([project, other]);
    recordRecentProject(other);
    expect(registerProject(project)).toBe(stamp);
    expect(await paths()).toEqual([other, project]);
  });

  it.each(['{}', '{', 'null', '{"ok":true,"results":[null]}', '{"ok":true,"results":[],"delivery":{}}'])(
    'isolates unreadable results and preserves their files (%s)', async raw => {
      recordRecentProject(project);
      const good = sample(1), broken = sample(2);
      const file = join(broken.dir, 'result.json');
      writeFileSync(file, raw);
      const runs = listHistoricalRuns();
      expect(runs).toHaveLength(2);
      expect(runs.find(r => r.runId === broken.id)).toMatchObject({
        unreadable: 'result.json', logDir: broken.dir, ok: null, cwd: project,
      });
      expect(getHistoricalRunDetail(broken.id)).toBeNull();
      expect(getHistoricalRunDetail(good.id)?.meta).toMatchObject({ ok: true, doneTasks: 1 });
      expect(await listProjects()).toMatchObject([{ path: project, runCount: 2 }]);
      expect(readFileSync(file, 'utf8')).toBe(raw);
    },
  );

  it('separates a broken plan from an unfinished run, even with no logs or result', () => {
    const pending = sample(1), invalid = sample(2), truncated = sample(3);
    rmSync(join(pending.dir, 'result.json'));
    writeFileSync(join(invalid.dir, 'plan.json'), JSON.stringify({ cwd: project, plan: { tasks: {} } }));
    writeFileSync(join(truncated.dir, 'plan.json'), '{');
    mkdirSync(join(home, 'runs', 'unrelated'));
    const runs = listHistoricalRuns();
    expect(runs).toHaveLength(3);
    expect(runs.find(r => r.runId === pending.id)).toMatchObject({ ok: null, totalTasks: 1 });
    expect(runs.find(r => r.runId === pending.id)).not.toHaveProperty('unreadable');
    expect(runs.find(r => r.runId === invalid.id)).toMatchObject({ unreadable: 'plan.json', cwd: project });
    expect(runs.find(r => r.runId === truncated.id)).toMatchObject({ unreadable: 'plan.json', cwd: '' });
    expect(listHistoricalRuns(project)).toHaveLength(2);
    expect(getHistoricalRunDetail(invalid.id)).toBeNull();
  });

  it('refreshes both lists from a single scan, including edits, additions and removals', async () => {
    recordRecentProject(project);
    const first = sample(1);
    const refresh = async (count: number, changed = count) => {
      resetReads();
      const runs = listHistoricalRuns();
      const projects = await listProjects(runs);
      expect(reads).toMatchObject({ listings: 1, plans: changed, results: changed, state: 1 });
      expect(projects).toMatchObject([{ runCount: count }]);
      return runs;
    };
    expect((await refresh(1))[0].doneTasks).toBe(1);
    expect((await refresh(1, 0))[0].doneTasks).toBe(1);
    writeFileSync(join(first.dir, 'result.json'), '{}');
    const second = sample(2);
    expect((await refresh(2)).find(r => r.runId === first.id)).toMatchObject({ unreadable: 'result.json' });
    rmSync(first.dir, { recursive: true });
    expect(await refresh(1, 0)).toMatchObject([{ runId: second.id }]);
    rmSync(second.dir, { recursive: true });
    expect(await refresh(0)).toEqual([]);
  });

  it('rereads only changed rows and keeps task bodies out of summaries and cached snapshots', () => {
    // macOS may legitimately include /private/tmp in the project's path.
    const first = sample(1, 'NO_BODY'.repeat(80_000));
    sample(2);
    const third = sample(3);
    const initial = listHistoricalRuns();
    initial[0].goal = 'changed in the renderer';
    resetReads();
    expect(JSON.stringify(listHistoricalRuns())).not.toMatch(/NO_BODY|changed in the renderer/);
    expect(reads).toMatchObject({ plans: 0, results: 0 });
    const path = join(first.dir, 'plan.json');
    const text = readFileSync(path, 'utf8');
    const before = statSync(path);
    writeFileSync(path, text.replace('run 1', 'run A'));
    utimesSync(path, before.atime, before.mtime);
    resetReads();
    expect(listHistoricalRuns(project).find((r) => r.runId === first.id)?.summary).toBe('run A');
    expect(reads).toMatchObject({ plans: 1, results: 1 });
    writeFileSync(join(third.dir, 'result.json'), '{');
    expect(listHistoricalRuns().find((r) => r.runId === third.id)?.unreadable).toBe('result.json');
    sample(3);
    expect(listHistoricalRuns().find((r) => r.runId === third.id)?.ok).toBe(true);
    rmSync(join(first.dir, 'result.json'));
    expect(listHistoricalRuns().find((r) => r.runId === first.id)?.ok).toBeNull();
    sample(1, 'replacement');
    expect(getHistoricalRunDetail(first.id)?.result?.results[0].text).toBe('replacement');
    expect(listHistoricalRuns().find((r) => r.runId === first.id)?.ok).toBe(true);
  });

  it('keeps an oversized goal available in detail without retaining a long list entry', () => {
    const { id, dir } = sample(1);
    const long = 'large'.repeat(3000);
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd: project, plan: { goal: long, tasks: [task] } }));
    sample(2);
    listHistoricalRuns();
    resetReads();
    expect(listHistoricalRuns().find((r) => r.runId === id)?.goal).toBe(long);
    expect(reads).toMatchObject({ plans: 1, results: 1 });
    expect(getHistoricalRunDetail(id)?.plan.goal).toBe(long);
  });

  it('refreshes reviews and folder identity even when result bytes do not change', () => {
    const { id, dir } = sample(1);
    const planFile = join(dir, 'plan.json');
    const plan = JSON.parse(readFileSync(planFile, 'utf8'));
    writeFileSync(planFile, JSON.stringify({ ...plan, projectKey: projectKey(project) }));
    expect(listHistoricalRuns(project)).toMatchObject([{ runId: id, hasReview: false }]);
    writeFileSync(join(dir, 'review.md'), 'review');
    const reviewer = join(dir, 'review-meta.json');
    writeFileSync(reviewer, '{"reviewer":"claude"}');
    expect(listHistoricalRuns()).toMatchObject([{ hasReview: true, reviewer: 'claude' }]);
    writeFileSync(reviewer, '{"reviewer":"gemini"}');
    expect(listHistoricalRuns()).toMatchObject([{ reviewer: 'gemini' }]);
    rmSync(join(dir, 'review.md'));
    expect(listHistoricalRuns()).toMatchObject([{ hasReview: false }]);
    renameSync(project, join(home, 'renamed'));
    mkdirSync(project);
    expect(listHistoricalRuns(project)).toEqual([]);
    expect(listHistoricalRuns()).toMatchObject([{ previousProject: true }]);
    expect(getHistoricalRunDetail(id)).toBeNull();
  });

  it('migrates the old 20-item state before eviction and keeps removal, hiding and reimport consistent', async () => {
    const dirs = Array.from({ length: 21 }, (_, n) => join(home, 'import-' + n));
    for (const dir of dirs) mkdirSync(dir);
    const recent = dirs.slice(0, 20).reverse().map(path => ({ path, lastOpenedAt: '2026-12-18T12:00:00.000Z' }));
    const state = join(home, 'desktop.json');
    writeFileSync(state, JSON.stringify({ recent, labels: { [dirs[0]]: 'earliest' } }));
    recordRecentProject(dirs[20]);
    expect(JSON.parse(readFileSync(state, 'utf8')).recent).toHaveLength(20);
    expect(knownProjectPaths()).toContain(dirs[0]);
    const projects = await listProjects();
    expect(projects).toHaveLength(21);
    expect(projects.find(p => p.path === dirs[0])?.name).toBe('earliest');
    await removeProjectEntry(dirs[0], false, vi.fn());
    expect(knownProjectPaths()).not.toContain(dirs[0]);
    expect(existsSync(dirs[0])).toBe(true);
    recordRecentProject(dirs[0]);
    recordRecentProject(dirs[0]);
    expect(knownProjectPaths()).toHaveLength(21);
    const trash = vi.fn(async () => {});
    await removeProjectEntry(dirs[20], true, trash);
    expect(trash).toHaveBeenCalledWith(dirs[20]);
    expect(knownProjectPaths()).not.toContain(dirs[20]);
  });

  it('keeps mismatched run identities locatable without attaching them to the current project', () => {
    const { id, dir } = sample(1);
    const file = join(dir, 'plan.json');
    const plan = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...plan, projectKey: '0'.repeat(64) }));
    expect(listHistoricalRuns()).toMatchObject([{ runId: id, logDir: dir, previousProject: true }]);
    expect(listHistoricalRuns(project)).toEqual([]);
    expect(getHistoricalRunDetail(id)).toBeNull();
  });

  it('keeps a previous folder’s alias and history out of a replacement at the same path', async () => {
    recordRecentProject(project);
    updateProjectMeta({ dir: project, name: 'private alias' });
    const old = sample(1);
    const overview = await listProjects();
    expect(overview).toMatchObject([{ name: 'private alias', runCount: 1 }]);
    expect(overview[0].projectKey).toBeTruthy();
    const before = new Date(Date.now() - 86_400_000);
    utimesSync(join(old.dir, 'plan.json'), before, before);
    renameSync(project, join(home, 'previous'));
    mkdirSync(project);
    recordRecentProject(project);
    const current = sample(2);
    const all = listHistoricalRuns();
    expect(all.find(r => r.runId === old.id)).toMatchObject({ previousProject: true, logDir: old.dir });
    expect(listHistoricalRuns(project)).toMatchObject([{ runId: current.id }]);
    expect(getHistoricalRunDetail(old.id)).toBeNull();
    const replacement = await listProjects(all);
    expect(replacement).toMatchObject([{ name: 'external', runCount: 1 }]);
    expect(replacement[0].projectKey).not.toBe(overview[0].projectKey);
    expect(existsSync(join(old.dir, 'result.json'))).toBe(true);
    updateProjectMeta({ dir: project, name: 'new alias' });
    expect(await listProjects()).toMatchObject([{ name: 'new alias', runCount: 1 }]);
  });

  it('does not revive an older, path-only alias after another project updates the state', async () => {
    const state = join(home, 'desktop.json');
    writeFileSync(state, JSON.stringify({ recent: [], labels: { [project]: 'old name' } }));
    const before = new Date(Date.now() - 86_400_000);
    utimesSync(state, before, before);
    recordRecentProject(project);
    expect(await listProjects()).toMatchObject([{ name: 'external' }]);
  });

  it('keeps all imports after a restart, without re-adding hidden or missing folders', async () => {
    const managed = join(root, 'managed');
    mkdirSync(managed);
    recordRecentProject(managed);
    await removeProjectEntry(managed, false, vi.fn());
    for (let i = 0; i < 21; i++) {
      const dir = join(home, 'import-' + i);
      mkdirSync(dir);
      recordRecentProject(dir);
    }
    updateProjectMeta({ dir: join(home, 'import-0'), name: 'first project' });
    vi.resetModules();
    const restarted = await import('../desktop/electron/projects.js');
    resetReads();
    const projects = await restarted.listProjects();
    expect(reads.state).toBe(1);
    expect(projects).toHaveLength(21);
    expect(projects.map(p => p.name)).toContain('first project');
    expect(projects.map(p => p.path)).not.toContain(managed);
    rmSync(join(home, 'import-0'), { recursive: true });
    expect(await restarted.listProjects()).toHaveLength(20);
    recordRecentProject(managed);
    expect((await restarted.listProjects()).filter(p => p.path === managed)).toHaveLength(1);
  });
});

// Optional local measurement. Do not gate CI on machine-dependent timings.
if (process.env.AGENT_HUB_HISTORY_BENCH === '1') {
  it.each([100, 1_000, 2_500])('measures a combined refresh of %i runs', async count => {
    const text = 'x'.repeat(4096);
    for (let i = 0; i < count; i++) sample(i, text);
    const times: number[] = [];
    let cold = 0;
    for (let pass = 0; pass < 4; pass++) {
      resetReads();
      const start = performance.now();
      const runs = listHistoricalRuns();
      await listProjects(runs);
      const elapsed = Math.round((performance.now() - start) * 10) / 10;
      if (pass === 0) cold = elapsed;
      else times.push(elapsed);
      expect(reads).toMatchObject({ listings: 1, plans: pass === 0 ? count : 0, results: pass === 0 ? count : 0 });
      expect(runs).toHaveLength(count);
    }
    console.log({ count, cold, times, median: [...times].sort((a, b) => a - b)[1], ...reads });
    sample(0, 'updated');
    resetReads();
    listHistoricalRuns();
    expect(reads).toMatchObject({ listings: 1, plans: 1, results: 1 });
  }, 30_000);
}
