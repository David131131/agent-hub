import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rename, mkdir, writeFile, readFile, readdir, realpath, rm, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { prepareArtifactTrash } from '../desktop/electron/workspaces.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { feedbackText } from '../desktop/src/shared/feedback.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { trialCopy } from '../desktop/electron/trialCopy.js';
import { ArtifactActions, saveExport } from '../desktop/electron/artifactActions.js';
import type { ProjectSessions } from '../desktop/electron/sessions.js';

let root: string;
let dir: string;
const runId = '20261219-132418-abc0';
beforeEach(async () => {
  root = await realpath(tempDir());
  dir = join(root, 'project');
  await mkdir(dir);
  vi.stubEnv('AGENT_HUB_HOME', root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('accepts versioned results and fixed launch requests only', () => {
  const item = { dir, runId, name: 'src/index.js', source: 'candidate', revision: 'r1' };
  validateIpc('hub:getArtifact', [item]);
  for (const patch of [
    { revision: '' },
    { name: '../index.js' },
    { name: 'C:\\x.js' },
    { source: 'generated' },
    { url: 'any' },
  ])
    expect(() => validateIpc('hub:getArtifact', [{ ...item, ...patch }])).toThrow();
  const request = { dir, kind: 'next', fingerprint: 'one' };
  validateIpc('hub:startRuntime', [request]);
  for (const patch of [
    { kind: 'unknown' },
    { args: [] },
    { command: 'run' },
    { url: 'https://example.com' },
    { runId: 'bad' },
  ])
    expect(() => validateIpc('hub:startRuntime', [{ ...request, ...patch }])).toThrow();
  expect(() =>
    validateIpc('hub:exportArtifacts', [{ dir, items: [item], format: 'file', destination: '/tmp/x' }]),
  ).toThrow();
});

it('keeps the source and modification target distinct and does not silently change members', () => {
  const draft = {
    item: { dir, runId, name: 'index.html', source: 'candidate' as const, revision: 'rev', conversationId: 'chat-a' },
    text: '修改标题',
    agent: 'codex' as const,
  };
  const text = feedbackText(draft, ['codex'], false);
  for (const part of [runId, 'index.html', 'chat-a', '候选', '修改目标是当前项目', '未附原始文件', 'Codex'])
    expect(text).toContain(part);
  expect(feedbackText(draft, ['codex'], true)).not.toContain('未附原始文件');
  expect(() => feedbackText(draft, [], false)).toThrow(/成员/);
});

it('requires explicit overwrite and preserves a file changed while preparing the export', async () => {
  const dest = join(root, 'result.md');
  const confirm = vi.fn(async () => false);
  const write = vi.fn(async (p: string) => writeFile(p, 'first'));
  expect(await saveExport(dest, confirm, write)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(await saveExport(dest, confirm, write)).toBe(false);
  expect(write).toHaveBeenCalledTimes(1);
  await expect(
    saveExport(
      dest,
      async () => true,
      async (p) => {
        await writeFile(p, 'output');
        await writeFile(dest, 'user edit');
      },
    ),
  ).rejects.toThrow();
  expect(await readFile(dest, 'utf8')).toBe('user edit');
  expect((await readdir(root)).sort()).toEqual(['project', 'result.md']);
  await saveExport(dest, async () => true, write);
  expect(await readFile(dest, 'utf8')).toBe('first');
});

it('copies a pending project without its database sidecars, credentials, hardlinks or Git metadata', async () => {
  for (const file of [
    '.git',
    '.env',
    '.env.local',
    'db.sqlite3',
    'db.sqlite3-journal',
    'x.db-wal',
    'x.db-shm',
    'id_ecdsa',
    'auth.json',
    'service-account.json',
    'index.html',
  ])
    await writeFile(join(dir, file), 'original');
  await link(join(dir, '.env'), join(dir, 'alias'));
  const copy = await trialCopy(dir, new AbortController().signal);
  try {
    expect(await readdir(copy.target)).toEqual(['index.html']);
    await writeFile(join(copy.target, 'index.html'), 'trial');
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe('original');
  } finally {
    await copy.release();
  }
  await expect(readdir(copy.target)).rejects.toThrow();
  const abort = new AbortController();
  abort.abort();
  await expect(trialCopy(dir, abort.signal)).rejects.toThrow();
});

it('uses only generated files of the active conversation and validates their actual storage', async () => {
  const conversationId = 'a';
  const asset = { id: 'preview.png', name: 'image.png', kind: 'image', size: 3 };
  const folder = join(root, 'workspaces', projectKey(dir) + '.media', conversationId);
  await mkdir(folder, { recursive: true });
  const path = join(folder, asset.id);
  await writeFile(path, 'png');
  const state = { path: dir, conversationId, messages: [{ artifact: asset }, { attachments: [asset] }] };
  const actions = new ArtifactActions(
    { previewRoot: () => dir, states: [state], asset: () => ({ asset, path }) } as unknown as ProjectSessions,
    () => {
      throw Error();
    },
  );
  const { items } = await actions.list({ dir, conversationId });
  expect(items).toHaveLength(1);
  const row = items[0];
  expect(Buffer.from(await actions.attachment(row)).toString()).toBe('png');
  state.conversationId = 'b';
  await expect(actions.read(row)).rejects.toThrow();
  state.conversationId = 'a';
  await link(path, join(dir, 'second'));
  await expect(actions.attachment(row)).rejects.toThrow();
});

it('only trashes the snapshot folder bound before moving a project', async () => {
  const loc = join(root, 'artifacts', projectKey(dir));
  await mkdir(loc, { recursive: true });
  const trash = vi.fn(async (_target: string) => {});
  const clean = prepareArtifactTrash(dir)!;
  await rename(dir, join(root, 'moved'));
  await clean(trash);
  expect(trash).toHaveBeenCalledWith(loc);
  await rename(loc, loc + '.saved');
  await mkdir(loc);
  await expect(clean(trash)).rejects.toThrow();
  expect(trash).toHaveBeenCalledTimes(1);
});
