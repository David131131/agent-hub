import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { editorFailure, listEditorFiles, readEditorFile, saveEditorFile } from '../desktop/electron/editor/index.js';

let root: string;
beforeEach(() => {
  root = tempDir('agent-hub-editor-');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const ok = async () => {};
const write = (name: string, value: string | Buffer) => writeFileSync(join(root, name), value);
const failure = (request: Promise<unknown>) => request.then(() => 'unexpected success', editorFailure);
const read = (path: string) => readEditorFile(root, path);
const save = (path: string, revision: string | null, text: string, check = ok) =>
  saveEditorFile(root, { path, revision, text }, check);

it('lists one directory lazily and searches project-relative paths without reading contents', async () => {
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'dist'));
  write('src/界面.TS', '你好');
  write('dist/app.js', '');
  write('notes.md', '界面');
  expect((await listEditorFiles(root, {})).entries).toEqual([
    { kind: 'folder', path: 'src' },
    { kind: 'file', path: 'notes.md' },
  ]);
  const entries = [{ kind: 'file', path: 'src/界面.TS' }];
  expect((await listEditorFiles(root, { folder: 'src' })).entries).toEqual(entries);
  expect((await listEditorFiles(root, { search: 'SRC/界面.ts' })).entries).toEqual(entries);
  expect((await listEditorFiles(root, { search: '界面' })).entries).toEqual(entries);
});

it('blocks unsafe names on all paths, including creation in forbidden directories', async () => {
  const check = vi.fn(ok);
  for (const name of [
    '../notes',
    '/etc/passwd',
    'a//b',
    'a/./b',
    'p\\q',
    'C:/abc',
    'CON.txt',
    'f:stream',
    'a\0b',
    '\u202eexe',
    'a.',
    'a ',
    '.env.local',
    'Config.Local.json',
    'id_rsa',
    'token.txt',
    'client-secret.json',
    'app.key',
    'secrets/foo',
    'node_modules/x',
    'vendor/x',
    'build/a',
    'dist/x',
    '.git/config',
    '．git/a',
  ]) {
    expect(await failure(read(name)), name).toBe('restricted');
    expect(await failure(save(name, null, 'x', check)), name).toBe('restricted');
  }
  expect(check).not.toHaveBeenCalled();
  expect(await failure(listEditorFiles(root, { folder: '..' }))).toBe('restricted');
  expect(editorFailure(new Error('unknown'))).toBe('io');
});

it('excludes hardlinks, symlinks and linked directories from listing, reading and saving', async () => {
  mkdirSync(join(root, 'src'));
  write('src/app', 'a');
  write('plain', 'p');
  linkSync(join(root, 'plain'), join(root, 'hard'));
  symlinkSync(join(root, 'src'), join(root, 'link'), 'junction');
  const names = ['plain', 'hard', 'link/app'];
  if (process.platform !== 'win32') {
    symlinkSync(join(root, 'src/app'), join(root, 'alias'));
    names.push('alias');
  }
  for (const name of names) {
    expect(await failure(read(name))).toBe('restricted');
    expect(await failure(save(name, null, 'x'))).toBe('restricted');
  }
  expect((await listEditorFiles(root, {})).entries).toEqual([{ kind: 'folder', path: 'src' }]);
  expect(await failure(save('link/new', null, 'x'))).toBe('restricted');
  expect(readdirSync(join(root, 'src'))).toEqual(['app']);
});

it('round trips BOM, CRLF, final line, UTF-8 and executable bits using the new revision', async () => {
  write('run', '\ufeff一\r\n二');
  if (process.platform !== 'win32') chmodSync(join(root, 'run'), 0o751);
  const original = await read('run');
  expect(original).toMatchObject({ text: '一\n二', bom: true, eol: 'crlf', path: 'run' });
  const saved = await save('run', original.revision, '①\n②\n');
  expect(readFileSync(join(root, 'run'), 'utf8')).toBe('\ufeff①\r\n②\r\n');
  expect(saved.revision).not.toBe(original.revision);
  expect(await read('run')).toEqual(saved);
  if (process.platform !== 'win32') expect(statSync(join(root, 'run')).mode & 0o777).toBe(0o751);
  expect(await failure(save('run', original.revision, 'old'))).toBe('conflict');
});

it('presents mixed line endings and read-only files without rewriting them', async () => {
  write('mixed', 'A\r\nB\nC\r');
  const mixed = await read('mixed');
  expect(mixed).toMatchObject({ eol: 'mixed', text: 'A\nB\nC\n', readOnly: 'mixed' });
  expect(await failure(save('mixed', mixed.revision, 'other'))).toBe('mixed');
  write('file', 'x');
  chmodSync(join(root, 'file'), 0o444);
  const file = await read('file');
  expect(file.readOnly).toBe('permissions');
  expect(await failure(save('file', file.revision, 'oops'))).toBe('permissions');
  expect(readFileSync(join(root, 'file'), 'utf8')).toBe('x');
});

it('rejects malformed UTF-8, binary controls and oversized bytes including serialized line endings', async () => {
  for (const data of [Buffer.from([0xc0, 0xaf]), 'x\0y', '\x01\x02']) {
    write('data', data);
    expect(await failure(read('data'))).toBe('binary');
  }
  expect(await failure(save('bad', null, '\ud801'))).toBe('binary');
  const limit = 1024 * 1024;
  const exact = 'é'.repeat(limit / 2);
  expect((await save('exact', null, exact)).text.length).toBe(limit / 2);
  write('large', exact + '!');
  expect(await failure(read('large'))).toBe('large');
  write('crlf', '\ufeffx\r\n');
  expect(await failure(save('crlf', (await read('crlf')).revision, '\n'.repeat(limit / 2)))).toBe('large');
  expect(await failure(save('large2', null, exact + '!'))).toBe('large');
});

it('creates exclusively in existing directories and never trims a filename', async () => {
  expect(await failure(save('src/test.txt', null, 'hello'))).toBe('missing');
  mkdirSync(join(root, 'src'));
  const path = 'src/ test.txt';
  const saved = await save(path, null, 'hello');
  expect(await read(path)).toEqual(saved);
  expect(await failure(save(path, null, 'replace'))).toBe('exists');
  expect(readdirSync(join(root, 'src'))).toEqual([' test.txt']);
});

it('rechecks exact content and identity after approval, even for identical replacements', async () => {
  write('notes', 'one');
  const first = await read('notes');
  expect(
    await failure(
      save('notes', first.revision, 'oops', async () => {
        write('notes', 'two');
      }),
    ),
  ).toBe('conflict');
  const next = await read('notes');
  expect(
    await failure(
      save('notes', next.revision, 'oops', async () => {
        write('replacement', 'two');
        renameSync(join(root, 'replacement'), join(root, 'notes'));
      }),
    ),
  ).toBe('conflict');
  expect(readFileSync(join(root, 'notes'), 'utf8')).toBe('two');
  expect(readdirSync(root)).toEqual(['notes']);
});

it('never publishes stale saves, releases locks, and rejects a second writer while waiting', async () => {
  const stale = async () => {
    throw new Error('wrong project');
  };
  expect(await failure(save('notes', null, 'a', stale))).toBe('stale');
  expect(readdirSync(root)).toEqual([]);
  let finish!: () => void;
  const paused = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const first = save('notes', null, 'b', () => paused);
  expect(await failure(save('notes', null, 'other'))).toBe('busy');
  finish();
  expect((await first).text).toBe('b');
  expect(readdirSync(root)).toEqual(['notes']);
});
