import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { editorFailure, listEditorFiles, readEditorFile, saveEditorFile } from '../desktop/electron/editor/index.js';

// Cause real filesystem changes precisely during publication, after the async check.
const injection = vi.hoisted(() => ({ afterFlush: undefined as undefined | (() => void) }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    fsyncSync(fd: number) {
      fs.fsyncSync(fd);
      injection.afterFlush?.();
    },
  };
});

let base: string;
let root: string;
beforeEach(() => {
  base = tempDir('agent-hub-fs-');
  root = join(base, 'project');
  mkdirSync(root);
});
afterEach(() => {
  injection.afterFlush = undefined;
  rmSync(base, { recursive: true, force: true });
});
const ok = async () => {};
const failure = (request: Promise<unknown>) => request.then(() => 'unexpected success', editorFailure);
const read = (path: string) => readEditorFile(root, path);
const save = (path: string, revision: string | null, text: string, check = ok) =>
  saveEditorFile(root, { path, revision, text }, check);
const write = (path: string, text: string) => writeFileSync(join(root, path), text);

it('refuses a different project, a different parent and a parent symlink at approval', async () => {
  const path = 'lib/main.ts';
  mkdirSync(join(root, 'lib'));
  expect(
    await failure(
      save(path, null, 'x', async () => {
        renameSync(root, join(base, 'old-project'));
        mkdirSync(join(root, 'lib'), { recursive: true });
      }),
    ),
  ).toBe('stale');
  expect(
    await failure(
      save(path, null, 'x', async () => {
        renameSync(join(root, 'lib'), join(base, 'old-lib'));
        mkdirSync(join(root, 'lib'));
      }),
    ),
  ).toBe('stale');
  expect(
    await failure(
      save(path, null, 'x', async () => {
        renameSync(join(root, 'lib'), join(base, 'outside'));
        symlinkSync(join(base, 'outside'), join(root, 'lib'), 'junction');
      }),
    ),
  ).toBe('restricted');
  expect(readdirSync(join(base, 'outside'))).toEqual([]);
  expect(readdirSync(join(base, 'old-lib'))).toEqual([]);
  expect(readdirSync(join(base, 'old-project', 'lib'))).toEqual([]);
});

it('rejects a linked root and a second hard link acquired during approval', async () => {
  write('doc', 'base');
  const alias = join(base, 'root-link');
  symlinkSync(root, alias, 'junction');
  expect(await failure(listEditorFiles(alias, {}))).toBe('restricted');
  expect(await failure(readEditorFile(alias, 'doc'))).toBe('restricted');
  const { revision } = await read('doc');
  expect(
    await failure(
      save('doc', revision, 'changed', async () => {
        linkSync(join(root, 'doc'), join(base, 'external'));
      }),
    ),
  ).toBe('restricted');
  expect(readFileSync(join(base, 'external'), 'utf8')).toBe('base');
});

it('does not confuse sibling paths or accept the first revision of a recreated file', async () => {
  write('first.ts', 'v1');
  write('second.ts', 'v1');
  const { revision } = await read('first.ts');
  expect(await failure(save('second.ts', revision, 'oops'))).toBe('conflict');
  renameSync(join(root, 'first.ts'), join(base, 'old'));
  write('first.ts', 'v1');
  expect(await failure(save('first.ts', revision, 'oops'))).toBe('conflict');
  rmSync(join(root, 'first.ts'));
  expect(await failure(save('first.ts', revision, 'oops'))).toBe('missing');
  expect(existsSync(join(root, 'first.ts'))).toBe(false);
});

it('allows unrelated saves and ignores changes to mutable caller input during verification', async () => {
  write('one', 'a');
  write('two', 'b');
  const first = await read('one');
  const second = await read('two');
  const input = { path: first.path, revision: first.revision, text: 'new a' };
  const check = vi.fn(async () => {
    input.text = 'changed';
    input.path = 'two';
    input.revision = second.revision;
    await save('two', second.revision, 'new b');
  });
  await saveEditorFile(root, input, check);
  expect(check).toHaveBeenCalledTimes(1);
  expect((await read('one')).text).toBe('new a');
  expect((await read('two')).text).toBe('new b');
});

it('does not expose or publish staging files on a failed flush and does not leave a lock', async () => {
  write('doc', 'old');
  const { revision } = await read('doc');
  injection.afterFlush = () => {
    throw new Error('failed flush');
  };
  expect(await failure(save('doc', revision, 'new'))).toBe('io');
  expect(await failure(save('fresh', null, 'new'))).toBe('io');
  expect(readdirSync(root)).toEqual(['doc']);
  expect((await read('doc')).text).toBe('old');
  injection.afterFlush = undefined;
  expect((await save('doc', revision, 'retry')).text).toBe('retry');
});

it('rechecks after staging existing and new files so an external writer wins', async () => {
  write('old', 'x');
  const { revision } = await read('old');
  injection.afterFlush = () => write('old', 'outside');
  expect(await failure(save('old', revision, 'oops'))).toBe('conflict');
  injection.afterFlush = () => write('new', 'outside');
  expect(await failure(save('new', null, 'oops'))).toBe('exists');
  expect(readdirSync(root).sort()).toEqual(['new', 'old']);
  expect((await read('old')).text).toBe('outside');
  expect((await read('new')).text).toBe('outside');
});

it('refuses an untrusted staging replacement and does not remove it', async () => {
  let temp = '';
  injection.afterFlush = () => {
    temp = readdirSync(root)[0];
    renameSync(join(root, temp), join(base, 'moved'));
    write(temp, 'someone else');
  };
  expect(await failure(save('doc', null, 'new'))).toBe('conflict');
  expect(existsSync(join(root, 'doc'))).toBe(false);
  expect(readFileSync(join(root, temp), 'utf8')).toBe('someone else');
});

it.skipIf(process.platform === 'win32')('will not block on a special file or replace it', async () => {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(join(root, 'sock'), resolve));
  try {
    expect(await failure(read('sock'))).toBe('restricted');
    expect(await failure(save('sock', null, 'oops'))).toBe('restricted');
    expect((await listEditorFiles(root, {})).entries).toEqual([]);
  } finally {
    socket.close();
  }
});

it.skipIf(process.platform === 'win32')('reports non-writable parents and checks permission changes', async () => {
  write('doc', 'v1');
  const { revision } = await read('doc');
  try {
    expect(await failure(save('doc', revision, 'v2', async () => chmodSync(root, 0o555)))).toBe('permissions');
    expect((await read('doc')).readOnly).toBe('permissions');
    expect(await failure(save('new', null, 'v2'))).toBe('permissions');
  } finally {
    chmodSync(root, 0o755);
  }
});

it('keeps project and folder scopes distinct and paginates deterministically', async () => {
  mkdirSync(join(root, 'src'));
  write('other.ts', '');
  for (let i = 222; i >= 0; i--) write('src/file' + i + '.ts', '');
  write('src/.hidden.ts', '');
  const query = { folder: 'src', search: '.ts' };
  const first = await listEditorFiles(root, query);
  const second = await listEditorFiles(root, { ...query, offset: first.nextOffset });
  const last = await listEditorFiles(root, { ...query, offset: second.nextOffset });
  expect(first.nextOffset).toBe(100);
  expect(second.nextOffset).toBe(200);
  expect(last.nextOffset).toBeUndefined();
  const names = [...first.entries, ...second.entries, ...last.entries].map((e) => e.path);
  expect(names).toEqual(Array.from({ length: 223 }, (_, i) => 'src/file' + i + '.ts'));
  for (const offset of [-1, 0.5, NaN, Infinity])
    expect(await failure(listEditorFiles(root, { offset }))).toBe('restricted');
});

it('bounds recursive scans even when many directories are empty', async () => {
  for (let i = 0; i < 520; i++) mkdirSync(join(root, 'd' + i));
  expect(await listEditorFiles(root, { search: 'none' })).toEqual({ entries: [], truncated: true });
  const shallow = await listEditorFiles(root, {});
  expect(shallow.truncated).toBeUndefined();
  expect(shallow.nextOffset).toBe(100);
});

it('stops a scan if the requested folder is swapped while the event loop runs', async () => {
  for (let i = 0; i < 160; i++) write('item' + i, '');
  const listing = listEditorFiles(root, {});
  renameSync(root, join(base, 'moved'));
  mkdirSync(root);
  write('other', '');
  expect(await failure(listing)).toBe('stale');
});

it('hides build bundles and credential backups without hiding ordinary source files', async () => {
  for (const name of [
    'dist-electron',
    'Example.app',
    'app.asar.unpacked',
    'logs',
    'auth.json.bak',
    'app.p8',
    'token.json',
    'serviceAccount.json',
    'app.log',
    'local.settings.json',
    'client_secret.json',
  ]) {
    write(name, '');
    expect(await failure(read(name)), name).toBe('restricted');
  }
  write('auth.ts', 'function login(token: string) {}');
  expect((await listEditorFiles(root, {})).entries).toEqual([{ kind: 'file', path: 'auth.ts' }]);
  write('innocuous.md', '-----BEGIN OPENSSH PRIVATE KEY-----\n');
  expect(await failure(read('innocuous.md'))).toBe('restricted');
  expect(await failure(save('new', null, '-----BEGIN PRIVATE KEY-----'))).toBe('restricted');
});

it('rejects mixed input and does not silently rewrite an unsaved buffer', async () => {
  expect(await failure(save('doc', null, 'a\r\nb\n'))).toBe('mixed');
  expect(readdirSync(root)).toEqual([]);
});

it('detects in-place changes to the staging content before replacing the destination', async () => {
  write('doc', 'old');
  const { revision } = await read('doc');
  injection.afterFlush = () => {
    const file = readdirSync(root).find((name) => name.startsWith('.agent-hub-'))!;
    write(file, 'bad');
  };
  expect(await failure(save('doc', revision, 'new'))).toBe('conflict');
  expect((await read('doc')).text).toBe('old');
  expect(readdirSync(root)).toEqual(['doc']);
});
