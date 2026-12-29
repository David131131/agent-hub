import { randomUUID } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inspectRepairSource, makeRepairCandidate } from '../src/core/desktopRepair.js';
import { newRunId } from '../src/core/executor.js';
import { checkCandidate, decideReview, reviewRecord } from '../src/core/review.js';
import { git, makeRepo, tempDir } from './helpers.js';

let dir: string, home: string;
const read = (path: string, file = 'README.md') => readFileSync(join(path, file), 'utf8');
beforeEach(() => {
  dir = makeRepo();
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
});
async function candidate(edit?: (path: string) => void) {
  const runId = newRunId();
  const { head } = await makeRepairCandidate({
    dir, source: await inspectRepairSource(dir), runId, agent: 'codex', conversationId: randomUUID(),
    signal: new AbortController().signal,
    work: async (path) => {
      writeFileSync(join(path, 'README.md'), 'new theme\n');
      edit?.(path);
    },
  });
  const record = reviewRecord(runId);
  return {
    record, target: record.target,
    decide: (action: 'accept' | 'discard' | 'undo') => decideReview(dir, runId, head, action),
  };
}

it.each(['accept', 'discard'] as const)('protects edits invisible to git status before %s', async action => {
  const { record, target, decide } = await candidate();
  git(target, 'update-index', '--assume-unchanged', 'README.md');
  writeFileSync(join(target, 'README.md'), 'my notes\n');
  expect(git(target, 'status', '--porcelain')).toBe('');
  await expect(decide(action)).rejects.toThrow(/候选/);
  expect(read(dir)).toBe('# test\n');
  expect(read(target)).toBe('my notes\n');
  expect(reviewRecord(record.run.runId).d.outcome).toBe('pending');
}, 20000);

it('refuses a copied replacement candidate with the same .git marker and HEAD', async () => {
  const { record, target, decide } = await candidate();
  renameSync(target, target + '.original');
  cpSync(target + '.original', target, { recursive: true });
  expect(git(target, 'rev-parse', 'HEAD')).toBe(record.range.head);
  await expect(decide('accept')).rejects.toThrow(/候选/);
  expect(read(dir)).toBe('# test\n');
  expect(read(target)).toBe('new theme\n');
}, 20000);

it('protects normalized edits to a tracked file that is outside the candidate diff', async () => {
  writeFileSync(join(dir, '.gitattributes'), '*.txt text eol=lf\n');
  writeFileSync(join(dir, 'notes.txt'), 'mine\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'notes');
  const { target, decide } = await candidate();
  writeFileSync(join(target, 'notes.txt'), 'mine\r\n');
  git(target, 'add', 'notes.txt');
  expect(git(target, 'status', '--porcelain')).toBe('');
  await expect(decide('discard')).rejects.toThrow(/候选/);
  expect(read(target, 'notes.txt')).toBe('mine\r\n');
}, 20000);

it.skipIf(process.platform === 'win32')('retains private permissions even when Git sees no change', async () => {
  const { target, decide } = await candidate();
  const path = join(target, 'README.md');
  chmodSync(path, 0o600);
  expect(git(target, 'status', '--porcelain')).toBe('');
  await expect(decide('discard')).rejects.toThrow(/候选/);
  expect(statSync(path).mode & 0o777).toBe(0o600);
}, 20000);

it('preserves the normal Git checkout of binary and CRLF files through adoption and undo', async () => {
  writeFileSync(join(dir, '.gitattributes'), '*.txt text eol=crlf\n*.bin -text\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'attributes');
  const bytes = Buffer.from([255, 1, 2, 0, 13, 10, 4, 0]);
  const { record, target, decide } = await candidate(path => {
    writeFileSync(join(path, '日常 [1].txt'), 'ready\r\n');
    writeFileSync(join(path, 'clock.bin'), bytes);
  });
  await checkCandidate(record);
  await decide('accept');
  expect(existsSync(target)).toBe(false);
  expect(read(dir, '日常 [1].txt')).toBe('ready\r\n');
  expect(readFileSync(join(dir, 'clock.bin'))).toEqual(bytes);
  await decide('undo');
  expect(read(dir)).toBe('# test\n');
  expect(existsSync(join(dir, 'clock.bin'))).toBe(false);
  expect(existsSync(join(dir, '日常 [1].txt'))).toBe(false);
}, 20000);
