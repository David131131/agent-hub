import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { inspectRepairSource, makeRepairCandidate, type RepairSource } from '../src/core/desktopRepair.js';
import { executePlan, newRunId } from '../src/core/executor.js';
import { checkCandidate, decideReview, reviewRecord } from '../src/core/review.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

let dir: string;
let home: string;
const file = (name: string) => join(dir, name);

beforeEach(() => {
  home = realpathSync(tempDir());
  vi.stubEnv('AGENT_HUB_HOME', home);
  dir = realpathSync(makeRepo());
  writeFileSync(file('.gitattributes'), '*.txt text eol=lf\n');
  writeFileSync(file('notes.txt'), 'committed\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'notes');
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { recursive: true, force: true });
});

// Exercise the existing delivery repair loop, not the desktop retest entry.
// The two workers are simulated. The same Node check runs against the real
// baseline, broken candidate and repaired version in isolated check folders.
const check = [
  'node',
  '-e',
  [
    "const fs = require('node:fs')",
    "if (!fs.existsSync('ledger.cjs')) { console.log('baseline'); process.exit(0) }",
    "const search = require('./ledger.cjs')",
    "require('node:assert/strict').deepEqual(search(['tea','coffee'], 'tea'), ['tea'], ['ledger','search','stale'].join(' '))",
    "console.log('ledger search passed')",
  ].join('; '),
];
const broken = 'module.exports = rows => rows\n';
const corrected = 'module.exports = (rows, term) => rows.filter(name => name.includes(term))\n';

async function runSnapshot(fix = true) {
  const writer = new MockAdapter('codex', (_, { cwd }) => {
    writeFileSync(join(cwd, 'ledger.cjs'), broken);
    return { text: 'initial implementation' };
  });
  const repair = new MockAdapter('gemini', (_, { cwd }) => {
    const old = readFileSync(join(cwd, 'ledger.cjs'), 'utf8');
    if (old.trim() !== broken.trim() || existsSync(join(cwd, '.env'))) throw Error('bad repair input');
    writeFileSync(join(cwd, 'ledger.cjs'), fix ? corrected : broken + '// still broken\n');
    writeFileSync(join(cwd, 'notes.txt'), 'updated\n');
    if (existsSync(join(cwd, 'old.bin'))) unlinkSync(join(cwd, 'old.bin'));
    return { text: 'attempted repair' };
  });
  const result = await executePlan(
    {
      goal: 'ledger search',
      summary: 'filter ledger entries',
      tasks: [{ id: 'search', type: 'backend', title: 'search', instructions: 'filter by term', dependsOn: [] }],
    },
    {
      cwd: dir,
      isolation: 'snapshot',
      manualReview: true,
      config: ConfigSchema.parse({ verification: { commands: [check], repairAgent: 'gemini', maxRepairRounds: 1 } }),
      adapters: { codex: writer, claude: writer, gemini: repair },
      available: new Set(['codex', 'gemini']),
      overrides: { search: 'codex' },
    },
  );
  expect(result.mode).toBe('snapshot');
  expect(writer.calls).toHaveLength(1);
  expect(repair.calls).toHaveLength(1);
  const attempt = repair.calls[0];
  // The joined error message can only come from the failed Node assertion.
  expect(attempt.prompt).toContain('ledger search stale');
  expect(attempt.opts.usageTag).toMatchObject({ kind: 'repair', runId: result.runId });
  const record = reviewRecord(result.runId);
  expect(new Set([dir, record.target, writer.calls[0].opts.cwd, attempt.opts.cwd]).size).toBe(4);
  expect(existsSync(attempt.opts.cwd)).toBe(false);
  expect(record.d.verification.baseline).toContainEqual(
    expect.objectContaining({ state: 'passed', detail: 'baseline' }),
  );
  expect(record.d.verification.repairs).toMatchObject([{ agent: 'gemini', errors: [check.join(' ')] }]);
  return record;
}

function projectState() {
  return {
    head: git(dir, 'rev-parse', 'HEAD'),
    index: git(dir, 'ls-files', '--stage', '-z'),
    notes: readFileSync(file('notes.txt')),
    mode: statSync(file('notes.txt')).mode & 0o777,
    draft: readFileSync(file('draft.txt')),
    env: readFileSync(file('.env')),
  };
}

function dirtyProject() {
  writeFileSync(file('notes.txt'), 'staged\n');
  git(dir, 'add', 'notes.txt');
  writeFileSync(file('notes.txt'), 'private\r\nunstaged\r\n');
  chmodSync(file('notes.txt'), 0o600);
  writeFileSync(file('draft.txt'), 'unrelated\r\n');
  writeFileSync(file('.env'), 'fixture only');
  writeFileSync(file('old.bin'), Buffer.from([0, 255, 15, 13, 10]));
  return projectState();
}

it('manually accepts the rechecked snapshot and restores user bytes, permissions and staged content on undo', async () => {
  const before = dirtyProject();
  const binary = readFileSync(file('old.bin'));
  expect(before.notes).toEqual(Buffer.from('private\r\nunstaged\r\n'));
  expect(git(dir, 'show', ':notes.txt')).toBe('staged');
  const { run, d, range, target } = await runSnapshot();
  expect(d).toMatchObject({ outcome: 'pending', published: false, verification: { status: 'passed' } });
  expect(d.verification.checks).toContainEqual(
    expect.objectContaining({ state: 'passed', detail: 'ledger search passed' }),
  );
  expect(readFileSync(join(target, 'ledger.cjs'), 'utf8').trim()).toBe(corrected.trim());
  expect(projectState()).toEqual(before);
  expect(existsSync(file('ledger.cjs'))).toBe(false);
  expect(readFileSync(file('old.bin'))).toEqual(binary);

  await decideReview(dir, run.runId, range.head, 'accept');
  expect(readFileSync(file('ledger.cjs'), 'utf8').trim()).toBe(corrected.trim());
  expect(existsSync(file('old.bin'))).toBe(false);
  expect(projectState()).toEqual({ ...before, notes: Buffer.from('updated\n') });
  if (process.platform !== 'win32') expect(projectState().mode).toBe(0o600);

  await decideReview(dir, run.runId, range.head, 'undo');
  expect(projectState()).toEqual(before);
  expect(git(dir, 'show', ':notes.txt')).toBe('staged');
  expect(readFileSync(file('old.bin'))).toEqual(binary);
  expect(existsSync(file('ledger.cjs'))).toBe(false);
}, 30000);

it('never offers a failed repair and keeps the initial failed candidate and dirty project unchanged', async () => {
  const before = dirtyProject();
  const { run, d, range, target } = await runSnapshot(false);
  expect(d).toMatchObject({ outcome: 'failed', published: false, verification: { status: 'failed' } });
  expect(d.verification.repairs[0].error).toBeTruthy();
  expect(readFileSync(join(target, 'ledger.cjs'), 'utf8').trim()).toBe(broken.trim());
  expect(readFileSync(join(target, 'notes.txt'), 'utf8')).toBe('private\nunstaged\n');
  expect(existsSync(join(target, 'old.bin'))).toBe(true);
  await expect(decideReview(dir, run.runId, range.head, 'accept')).rejects.toThrow();
  expect(projectState()).toEqual(before);
  expect(existsSync(file('ledger.cjs'))).toBe(false);
}, 30000);

it('does not route a pending snapshot or a now-dirty project through the Git desktop repair entry', async () => {
  const clean = await inspectRepairSource(dir);
  const original = await runSnapshot();
  const { run, d, range } = original;
  expect(d.outcome).toBe('pending');
  expect(git(dir, 'status', '--porcelain')).toBe('');
  const work = vi.fn(async () => {});
  const dispatch = (source: RepairSource) =>
    makeRepairCandidate({
      dir,
      agent: 'codex',
      source,
      work,
      runId: newRunId(),
      conversationId: randomUUID(),
      signal: new AbortController().signal,
    });
  await expect(inspectRepairSource(dir, run.runId)).rejects.toThrow(/快照/);
  await expect(dispatch({ ...clean, runId: run.runId, head: range.head })).rejects.toThrow(/快照/);
  const before = dirtyProject();
  await expect(inspectRepairSource(dir)).rejects.toThrow(/干净/);
  await expect(dispatch(clean)).rejects.toThrow(/干净/);
  expect(work).not.toHaveBeenCalled();
  await checkCandidate(original);
  await expect(decideReview(dir, run.runId, range.head, 'accept')).rejects.toThrow(/原项目已改变/);
  expect(projectState()).toEqual(before);
  expect(existsSync(file('ledger.cjs'))).toBe(false);
}, 30000);
