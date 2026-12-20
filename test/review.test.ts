import {projectStorage} from '../desktop/electron/storage.js';
import {vi} from 'vitest';
import { resolvePreviewRoot, projectMedia } from '../desktop/electron/projectPreview.js';
import { realpathSync } from 'node:fs';
import { diffLines } from '../desktop/src/shared/diffLines.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { beforeEach, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, executePlan, normalizePlan, type AgentId } from '../src/core/index.js';
import { decideReview, reviewRecord } from '../src/core/review.js';
import { changeList, filePatch } from '../desktop/electron/diff.js';
import { previewFile } from '../desktop/electron/preview.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  process.env.AGENT_HUB_HOME = tempDir();
});
const read = (cwd: string, file = 'README.md') => readFileSync(join(cwd, file), 'utf8');
const plan = normalizePlan({
  tasks: [{ id: 'write', type: 'backend', title: 'write', instructions: 'save text' }],
}).plan!;
async function prepare(cwd: string, mode: 'worktree' | 'snapshot' = 'worktree', edit?: (dir: string) => void) {
  const codex = new MockAdapter('codex', (_, opts) => {
    writeFileSync(join(opts.cwd, 'README.md'), 'changed\n');
    edit?.(opts.cwd);
    return { text: 'done' };
  });
  const run = await executePlan(plan, {
    cwd,
    manualReview: true,
    isolation: mode,
    config: ConfigSchema.parse({ verification: { maxRepairRounds: 0 } }),
    adapters: { codex, claude: codex, gemini: codex },
    available: new Set<AgentId>(['codex']),
  });
  const id = run.runId;
  expect(run.delivery?.comparison, run.delivery?.error).toBeDefined();
  const record = reviewRecord(id);
  const act = (a: 'accept' | 'discard' | 'undo') => decideReview(cwd, id, record.range.head, a);
  return { id, act, record };
}

it('pins a per-task diff, accepts after reload, and restores the tree with a forward commit', async () => {
  const cwd = makeRepo(),
    base = git(cwd, 'rev-parse', 'HEAD');
  const { id, act, record } = await prepare(cwd, 'worktree', (dir) => {
    writeFileSync(join(dir, 'a[1] 中文.txt'), 'text\n');
    writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 2, 4]));
    writeFileSync(join(dir, '.env'), 'SECRET=hidden');
  });
  expect(record.d.outcome).toBe('pending');
  expect(record.d.published).toBe(false);
  expect(read(cwd)).toBe('# test\n');
  expect((await previewFile(id, 'README.md')).body).toBe('changed\n');
  const root = realpathSync(cwd);
  await expect(resolvePreviewRoot(realpathSync(makeRepo()), id)).rejects.toThrow();
  expect(new TextDecoder().decode(await projectMedia(await resolvePreviewRoot(root, id), 'README.md'))).toBe(
    'changed\n',
  );
  expect(new TextDecoder().decode(await projectMedia(await resolvePreviewRoot(root), 'README.md'))).toBe('# test\n');
  const list = await changeList(record);
  expect(list.tasks[0].id).toBe('write');
  expect(list.files.find((f) => f.name === 'bin.dat')?.binary).toBe(true);
  expect(list.files.find((f) => f.name === '.env')?.restricted).toBe(true);
  await expect(filePatch(record, '.env')).rejects.toThrow();
  await expect(filePatch(record, '../README.md')).rejects.toThrow();
  await expect(filePatch(record, 'missing.txt')).rejects.toThrow();
  await expect(changeList(record, 'other')).rejects.toThrow();
  expect((await filePatch(record, 'a[1] 中文.txt')).text).toContain('+text');
  expect((await filePatch(record, 'README.md', 'write')).text).toContain('-# test\n+changed');
  await expect(decideReview(makeRepo(), id, record.range.head, 'accept')).rejects.toThrow();
  await expect(decideReview(cwd, id, base, 'accept')).rejects.toThrow();
  const accepted = await act('accept');
  expect(accepted.ok).toBe(true);
  await expect(resolvePreviewRoot(root, id)).rejects.toThrow();
  expect(read(cwd)).toBe('changed\n');
  expect(existsSync(record.target)).toBe(false);
  await expect(act('accept')).rejects.toThrow();
  const rolled = await act('undo');
  expect(rolled.delivery?.outcome).toBe('reverted');
  expect(git(cwd, 'rev-parse', 'HEAD^')).toBe(accepted.publishedSha);
  expect(git(cwd, 'rev-parse', 'HEAD^{tree}')).toBe(git(cwd, 'rev-parse', base + '^{tree}'));
  expect(git(cwd, 'status', '--porcelain')).toBe('');
  expect((await filePatch(reviewRecord(id), 'README.md')).text).toContain('+changed');
  await expect(act('undo')).rejects.toThrow();
}, 20000);

it('refuses changes to the candidate and original, discards only the candidate', async () => {
  const cwd = makeRepo();
  const { act, record } = await prepare(cwd);
  writeFileSync(join(record.target, 'mine.txt'), 'user');
  await expect(act('accept')).rejects.toThrow('候选');
  await expect(act('discard')).rejects.toThrow('候选');
  unlinkSync(join(record.target, 'mine.txt'));
  git(cwd, 'switch', '-c', 'other');
  await expect(act('accept')).rejects.toThrow('分支');
  writeFileSync(join(cwd, 'README.md'), 'mine');
  const discarded = await act('discard');
  expect(discarded.delivery?.outcome).toBe('discarded');
  expect(existsSync(record.target)).toBe(false);
  expect(read(cwd)).toBe('mine');
  await expect(act('accept')).rejects.toThrow();
}, 12000);

it('refuses undo on local edits, another branch or later commits', async () => {
  const cwd = makeRepo();
  const { act } = await prepare(cwd);
  await act('accept');
  git(cwd, 'switch', '-c', 'other');
  await expect(act('undo')).rejects.toThrow('分支');
  git(cwd, 'switch', 'main');
  writeFileSync(join(cwd, 'mine.txt'), 'preserve');
  await expect(act('undo')).rejects.toThrow('改动');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-m', 'new');
  await expect(act('undo')).rejects.toThrow('改动');
  expect(read(cwd, 'mine.txt')).toBe('preserve');
  expect(read(cwd)).toBe('changed\n');
}, 12000);

it('preserves pre-existing staged, unstaged and untracked snapshot files through undo', async () => {
  const cwd = makeRepo();
  const head = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'README.md'), 'staged\n');
  git(cwd, 'add', 'README.md');
  writeFileSync(join(cwd, 'README.md'), 'mine\n');
  writeFileSync(join(cwd, 'note.txt'), 'local\n');
  const { act, id } = await prepare(cwd, 'snapshot', (d) => {
    unlinkSync(join(d, 'note.txt'));
    writeFileSync(join(d, 'new.txt'), 'new\n');
  });
  expect(read(cwd)).toBe('mine\n');
  expect((await changeList(reviewRecord(id))).files.find((f) => f.name === 'note.txt')?.status).toBe('D');
  await act('accept');
  expect(read(cwd)).toBe('changed\n');
  expect(git(cwd, 'show', ':README.md')).toBe('staged');
  expect(existsSync(join(cwd, 'note.txt'))).toBe(false);
  await act('undo');
  expect(read(cwd)).toBe('mine\n');
  expect(read(cwd, 'note.txt')).toBe('local\n');
  expect(existsSync(join(cwd, 'new.txt'))).toBe(false);
  expect(git(cwd, 'show', ':README.md')).toBe('staged');
  expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head);
}, 20000);

it('detects a staging-only change before snapshot acceptance and file edits before undo', async () => {
  const cwd = makeRepo();
  writeFileSync(join(cwd, 'README.md'), 'mine\n');
  const first = await prepare(cwd, 'snapshot');
  git(cwd, 'add', 'README.md');
  await expect(first.act('accept')).rejects.toThrow('暂存区');
  expect(read(cwd)).toBe('mine\n');
  const second = await prepare(cwd, 'snapshot');
  await second.act('accept');
  writeFileSync(join(cwd, 'README.md'), 'new edits');
  await expect(second.act('undo')).rejects.toThrow('改变');
  expect(read(cwd)).toBe('new edits');
}, 20000);

it('never promotes a failed verification to reviewable delivery', async () => {
  const cwd = makeRepo();
  const { act, record } = await prepare(cwd, 'worktree', (dir) => writeFileSync(join(dir, 'invalid.json'), '{'));
  expect(record.d.outcome).toBe('failed');
  expect((await filePatch(record, 'invalid.json')).text).toContain('+{');
  await expect(act('accept')).rejects.toThrow();
  expect(read(cwd)).toBe('# test\n');
}, 12000);

it('keeps only Git objects for snapshots and releases the discarded store', async () => {
  const cwd = makeRepo();
  writeFileSync(join(cwd, 'README.md'), 'local files');
  const { act, record } = await prepare(cwd, 'snapshot');
  expect(existsSync(join(record.repo, 'README.md'))).toBe(false);
  const result = await act('discard');
  expect(result.delivery?.cleanupWarning).toBeUndefined();
  expect(existsSync(record.repo)).toBe(false);
  expect(read(cwd)).toBe('local files');
}, 12000);

it('keeps source line numbers aligned through hunk headers, empty and header-like lines', () => {
  const lines = diffLines(
    'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -10,2 +20,3 @@\n some\n--- old\n+++ new\n+\n@@ -40 +60 @@\n more\n',
  );
  expect(lines.map((row) => [row.before, row.after])).toEqual([
    [undefined, undefined],
    [10, 20],
    [11, undefined],
    [undefined, 21],
    [undefined, 22],
    [undefined, undefined],
    [40, 60],
  ]);
});
it('restricts review IPC to recorded runs, pinned commit IDs and known decisions', () => {
  const id = '20261219-205830-8fdd',
    head = 'a'.repeat(40);
  expect(() => validateIpc('hub:decideReview', [id, head, 'accept'])).not.toThrow();
  expect(() => validateIpc('hub:decideReview', [id, 'HEAD', 'accept'])).toThrow();
  expect(() => validateIpc('hub:decideReview', [id, head, 'force'])).toThrow();
  expect(() => validateIpc('hub:changeList', ['../other'])).toThrow();
  expect(() => validateIpc('hub:filePatch', [id, 'readme', 'T1', 'another'])).toThrow();
});
it('attributes overlapping edits separately and allows only successful work in a partial delivery', async () => {
  const cwd = makeRepo();
  const mixed = normalizePlan({
    tasks: ['a', 'b', 'c'].map((id, i) => ({
      id,
      title: 'edit ' + id,
      type: 'backend',
      instructions: 'append',
      dependsOn: i ? [i === 1 ? 'a' : 'b'] : [],
    })),
  }).plan!;
  let count = 0;
  const codex = new MockAdapter('codex', (_, opts) => {
    if (++count === 3) return { ok: false, error: 'worker failed' };
    writeFileSync(join(opts.cwd, 'README.md'), 'pass ' + count + '\n');
    return { text: 'ok' };
  });
  const run = await executePlan(mixed, {
    cwd,
    manualReview: true,
    config: ConfigSchema.parse({ maxTaskRetries: 0 }),
    adapters: { codex, claude: codex, gemini: codex },
    available: new Set<AgentId>(['codex']),
  });
  const record = reviewRecord(run.runId);
  expect(record.d.outcome).toBe('pending');
  expect(record.range.incomplete).toBe(true);
  expect((await filePatch(record, 'README.md', 'a')).text).toContain('+pass 1');
  expect((await filePatch(record, 'README.md', 'b')).text).toContain('-pass 1\n+pass 2');
  expect((await filePatch(record, 'README.md')).text).not.toContain('pass 1');
  const result = await decideReview(cwd, run.runId, record.range.head, 'accept');
  expect(result.delivery?.outcome).toBe('partial');
  expect(read(cwd)).toBe('pass 2\n');
  expect(existsSync(run.results[2].keptWorktree!)).toBe(true);
}, 20000);

it('limits the preview to the start of a long diff and guards directory pathspecs', async () => {
  const cwd = makeRepo();
  const { record } = await prepare(cwd, 'worktree', (dir) => {
    writeFileSync(join(dir, 'long.txt'), 'head of long file\n' + 't'.repeat(250000) + '\nend of long file\n');
  });
  const patch = await filePatch(record, 'long.txt');
  expect(patch.truncated).toBe(true);
  expect(patch.text).toContain('head of long file');
  expect(patch.text).not.toContain('end of long file');
  await expect(filePatch(record, '.')).rejects.toThrow();
}, 12000);
it('offers a private snapshot only after undo and protects an extra Git ref', async () => {
  const cwd = makeRepo();
  writeFileSync(join(cwd, 'README.md'), '# before');
  const { record, act } = await prepare(cwd, 'snapshot');
  async function candidates() {
    const now = Date.now();
    const fake = vi.spyOn(Date, 'now').mockReturnValue(now + 110 * 86400000);
    try {
      return (await projectStorage(cwd, 90)).candidates.filter((i) => i.group === 'snapshots');
    } finally { fake.mockRestore(); }
  }
  expect(await candidates()).toEqual([]);
  await act('accept');
  expect(await candidates()).toEqual([]);
  await act('undo');
  expect(await candidates()).toHaveLength(1);
  git(record.repo, 'branch', 'still-needed', record.range.head);
  expect(await candidates()).toEqual([]);
  expect(read(cwd)).toBe('# before');
});
