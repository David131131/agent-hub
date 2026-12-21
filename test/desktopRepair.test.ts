import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changeList, filePatch } from '../desktop/electron/diff.js';
import { resolvePreviewRoot } from '../desktop/electron/projectPreview.js';
import { getHistoricalRunDetail, listHistoricalRuns } from '../desktop/electron/runs.js';
import { inspectRepairSource, makeRepairCandidate, type RepairSource } from '../src/core/desktopRepair.js';
import { executePlan, newRunId } from '../src/core/executor.js';
import { ConfigSchema } from '../src/core/config.js';
import { failedRetry } from '../src/core/recovery.js';
import { checkCandidate, decideReview, reviewRecord, workRoot } from '../src/core/review.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

let dir: string;
let home: string;
const conversationId = randomUUID();
const read = (dir: string, name = 'README.md') => readFileSync(join(dir, name), 'utf8');
const edit = (dir: string, content: string) => writeFileSync(join(dir, 'README.md'), content + '\n');

beforeEach(() => {
  home = realpathSync(tempDir());
  dir = realpathSync(makeRepo());
  vi.stubEnv('AGENT_HUB_HOME', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { force: true, recursive: true });
});

function repair(
  source: RepairSource,
  work: (cwd: string) => Promise<void>,
  runId = newRunId(),
  signal = new AbortController().signal,
) {
  return makeRepairCandidate({ dir, source, agent: 'codex', conversationId, runId, signal, work });
}

async function oldCandidate() {
  const worker = new MockAdapter('codex', (_, opts) => {
    edit(opts.cwd, 'old');
    writeFileSync(join(opts.cwd, 'untouched.txt'), 'keep me');
    return { text: 'done' };
  });
  const { runId } = await executePlan(
    {
      goal: 'initial app',
      summary: 'first revision',
      tasks: [{ id: 'write', type: 'general', title: 'write', instructions: 'write two files', dependsOn: [] }],
    },
    {
      cwd: dir,
      conversationId,
      manualReview: true,
      isolation: 'worktree',
      config: ConfigSchema.parse({ verification: { maxRepairRounds: 0 } }),
      adapters: { codex: worker, claude: worker, gemini: worker },
      available: new Set(['codex']),
    },
  );
  return { source: await inspectRepairSource(dir, runId), record: reviewRecord(runId) };
}

it('keeps both candidates, shows repair-only vs complete diffs, accepts and restores the project', async () => {
  const { source, record: old } = await oldCandidate();
  const invoked = vi.fn(async (path: string) => {
    expect(read(path)).toBe('old\n');
    expect(git(path, 'rev-parse', 'HEAD')).toBe(source.head);
    edit(path, 'fixed');
    git(path, 'commit', '-am', 'worker already committed');
    writeFileSync(join(path, 'app.txt'), 'more edits');
  });
  const result = await repair(source, invoked);
  expect(invoked).toHaveBeenCalledOnce();
  expect(result.files).toEqual(['README.md', 'app.txt']);
  const { runId, head } = result;
  const record = reviewRecord(runId);
  expect(record.d.outcome).toBe('pending');
  expect(record.d.verification.status).toBe('unverified');
  expect(record.range).toEqual({ base: source.base, head, mode: 'worktree' });
  expect(JSON.parse(read(record.run.logDir, 'plan.json')).desktopRepairSource).toEqual(source);
  const history = listHistoricalRuns(dir);
  expect(history).toHaveLength(2);
  expect(
    history.every((row) => !row.unreadable && row.outcome === 'pending' && row.conversationId === conversationId),
  ).toBe(true);
  expect(getHistoricalRunDetail(runId)?.meta?.runId).toBe(runId);
  expect(read(await resolvePreviewRoot(dir, runId))).toBe('fixed\n');
  expect(read(dir)).toBe('# test\n');
  expect((await changeList(record)).files.map((f) => f.name)).toEqual(['README.md', 'app.txt', 'untouched.txt']);
  expect((await changeList(record, 'repair')).files.map((f) => f.name)).toEqual(result.files);
  expect((await filePatch(record, 'README.md', 'repair')).text).toContain('-old\n+fixed');
  expect((await filePatch(record, 'README.md')).text).toContain('-# test\n+fixed');
  await decideReview(dir, runId, head, 'accept');
  expect(read(dir)).toBe('fixed\n');
  expect(read(dir, 'untouched.txt')).toBe('keep me');
  await expect(inspectRepairSource(dir, runId)).rejects.toThrow();
  await decideReview(dir, runId, head, 'undo');
  expect(read(dir)).toBe('# test\n');
  expect(existsSync(join(dir, 'app.txt'))).toBe(false);
  expect(existsSync(join(dir, 'untouched.txt'))).toBe(false);
  expect(read(old.target)).toBe('old\n');
  await checkCandidate(old);
}, 30000);

it('refuses modified or discarded candidates, and another project with the same commits', async () => {
  const { source, record } = await oldCandidate();
  const work = vi.fn(async () => {});
  const other = join(home, 'other');
  cpSync(dir, other, { recursive: true });
  await expect(inspectRepairSource(other, source.runId)).rejects.toThrow();
  edit(record.target, 'foreign edit');
  await expect(repair(source, work)).rejects.toThrow();
  edit(record.target, 'old');
  const saved = record.target + '.saved';
  renameSync(record.target, saved);
  cpSync(saved, record.target, { recursive: true });
  await expect(repair(source, work)).rejects.toThrow();
  renameSync(record.target, record.target + '.duplicate');
  renameSync(saved, record.target);
  await decideReview(dir, source.runId!, source.head, 'discard');
  await expect(repair(source, work)).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
}, 30000);

it('rejects dirty, detached, moved, rebranched and advanced sources before invoking the worker', async () => {
  const source = await inspectRepairSource(dir);
  const work = vi.fn(async () => {});
  git(dir, 'switch', '--detach');
  await expect(inspectRepairSource(dir)).rejects.toThrow();
  git(dir, 'switch', '-c', 'another');
  await expect(repair(source, work)).rejects.toThrow();
  git(dir, 'switch', 'main');
  const old = join(home, 'saved');
  renameSync(dir, old);
  cpSync(old, dir, { recursive: true });
  await expect(repair(source, work)).rejects.toThrow();
  const next = await inspectRepairSource(dir);
  edit(dir, 'local');
  await expect(repair(next, work)).rejects.toThrow();
  git(dir, 'commit', '-am', 'new revision');
  await expect(repair(next, work)).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
  expect(listHistoricalRuns(dir)).toHaveLength(0);
}, 20000);

it('does not overwrite a previous run directory or dispatch pre-cancelled or invalid requests', async () => {
  const source = await inspectRepairSource(dir);
  const work = vi.fn(async () => {});
  const id = newRunId();
  const logs = join(home, 'runs', id);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'plan.json'), 'original');
  await expect(repair(source, work, id)).rejects.toThrow();
  await expect(repair(source, work, '../other')).rejects.toThrow();
  await expect(repair(source, work, newRunId(), AbortSignal.abort())).rejects.toThrow();
  expect(read(logs, 'plan.json')).toBe('original');
  expect(work).not.toHaveBeenCalled();
});

it('never proposes an empty change, including an empty commit', async () => {
  const source = await inspectRepairSource(dir);
  for (const commit of [false, true]) {
    const runId = newRunId();
    await expect(
      repair(
        source,
        async (path) => {
          if (commit) git(path, 'commit', '--allow-empty', '-m', 'empty');
        },
        runId,
      ),
    ).rejects.toThrow(/新改动/);
    expect(failedRetry(runId, dir)).toBeUndefined();
    expect(listHistoricalRuns(dir).find((row) => row.runId === runId)?.outcome).toBe('failed');
    expect(existsSync(join(workRoot(dir, runId), '_delivery'))).toBe(commit);
  }
}, 20000);

it('retains ignored files on cancellation without publishing a candidate or retrying', async () => {
  writeFileSync(join(dir, '.gitignore'), 'cache/\n');
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-m', 'ignore cache');
  const source = await inspectRepairSource(dir);
  const runId = newRunId();
  const controller = new AbortController();
  await expect(
    repair(
      source,
      async (path) => {
        mkdirSync(join(path, 'cache'));
        writeFileSync(join(path, 'cache', 'local.bin'), 'keep');
        controller.abort();
      },
      runId,
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(read(join(workRoot(dir, runId), '_delivery'), 'cache/local.bin')).toBe('keep');
  expect(listHistoricalRuns(dir)[0]?.outcome).toBe('cancelled');
  expect(failedRetry(runId, dir)).toBeUndefined();
  expect(read(dir)).toBe('# test\n');
}, 15000);

it('does not commit a changed checkout or offer a stale candidate if the project changes during repair', async () => {
  const source = await inspectRepairSource(dir);
  for (const action of ['branch', 'baseline'] as const) {
    const runId = newRunId();
    await expect(
      repair(
        source,
        async (path) => {
          if (action === 'branch') git(path, 'switch', '-c', 'foreign');
          else edit(dir, 'user-edited');
          edit(path, 'generated');
        },
        runId,
      ),
    ).rejects.toThrow();
    const target = join(workRoot(dir, runId), '_delivery');
    expect(git(target, 'rev-parse', 'HEAD')).toEqual(source.head);
    expect(read(target)).toBe('generated\n');
    expect(listHistoricalRuns(dir).find((row) => row.runId === runId)?.outcome).toBe('failed');
  }
  expect(read(dir)).toBe('user-edited\n');
}, 20000);

it('rejects a failed worker without saving error secrets or routing to ordinary task retry', async () => {
  const source = await inspectRepairSource(dir);
  const runId = newRunId();
  const work = vi.fn(async () => {
    throw Error('private failure');
  });
  await expect(repair(source, work, runId)).rejects.toThrow('private failure');
  expect(work).toHaveBeenCalledOnce();
  expect(existsSync(join(workRoot(dir, runId), '_delivery'))).toBe(false);
  const detail = getHistoricalRunDetail(runId);
  expect(detail?.meta.outcome).toBe('failed');
  expect(detail?.retryTasks).toBeUndefined();
  expect(JSON.stringify(detail)).not.toContain('private failure');
}, 15000);

it('never stages changes in an identical replacement of the isolated checkout', async () => {
  const source = await inspectRepairSource(dir);
  const runId = newRunId();
  await expect(
    repair(
      source,
      async (path) => {
        const saved = path + '.saved';
        renameSync(path, saved);
        cpSync(saved, path, { recursive: true });
        edit(path, 'unrelated');
      },
      runId,
    ),
  ).rejects.toThrow();
  const target = join(workRoot(dir, runId), '_delivery');
  expect(git(target, 'rev-parse', 'HEAD')).toBe(source.head);
  expect(git(target, 'diff', '--cached', '--name-only')).toBe('');
  expect(read(target)).toBe('unrelated\n');
  expect(read(dir)).toBe('# test\n');
}, 15000);
