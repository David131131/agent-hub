import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { createToolSession, hubTools, type ToolSessionOptions } from '../src/core/hubTools/index.js';

let top: string, cwd: string, controller: AbortController;
let session: ReturnType<typeof createToolSession>;
const approve = vi.fn(async (_request: Parameters<NonNullable<ToolSessionOptions['approve']>>[0]) => true);
const call = (name: string, args: unknown = {}) => session.execute({ name, arguments: args });
const read = (path: string) => call('read_file', { path });
const create = (path: string, content = 'new') => call('create_file', { path, content });
const edit = (path: string, oldText: string, newText: string) => call('edit_file', { path, oldText, newText });
function setup(mode: ToolSessionOptions['mode'] = 'auto') {
  session = createToolSession({ cwd, mode, approve, signal: controller.signal });
}
beforeEach(() => {
  top = realpathSync(tempDir('hub-safe-tools-'));
  cwd = join(top, '项目 A');
  mkdirSync(cwd);
  controller = new AbortController();
  approve.mockReset().mockResolvedValue(true);
  setup();
});
afterEach(() => {
  controller.abort();
  rmSync(top, { force: true, recursive: true });
});
it('exposes eight strict object schemas and rejects unrecognized or escalated actions', async () => {
  expect(hubTools.map((t) => t.name).sort()).toEqual(
    [
      'list_files',
      'read_file',
      'search_files',
      'create_file',
      'edit_file',
      'git_status',
      'git_diff',
      'run_check',
    ].sort(),
  );
  for (const tool of hubTools) {
    expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
    expect(JSON.stringify(tool.parameters)).not.toMatch(/"\$ref"|"pattern"/);
    expect(typeof tool.description).toBe('string');
    expect(tool.description.length).toBeGreaterThan(5);
  }
  expect((await create('large.txt', '文'.repeat(11000))).ok).toBe(false);
  for (const name of ['delete_file', 'terminal', 'fetch', 'git_push', 'constructor', '__proto__']) {
    expect((await call(name)).ok).toBe(false);
  }
  for (const args of [
    null,
    [],
    '{}',
    { path: 'ok', mode: 'full' },
    { path: 'ok', cwd: top },
    JSON.parse('{"__proto__":{},"path":"ok"}'),
  ])
    expect((await call('read_file', args)).ok).toBe(false);
  expect(approve).not.toHaveBeenCalled();
});
it('creates UTF-8 files with missing parents, pages listings and reads numbered ranges', async () => {
  expect((await create('src/简短 demo.ts', '一\n二\n三\n四\n')).ok).toBe(true);
  expect((await create('src/z.ts', 'Z')).ok).toBe(true);
  expect((await call('list_files')).output).toContain('src/');
  const first = await call('list_files', { path: 'src', limit: 1 });
  expect(first.output).toContain('offset=1');
  const second = await call('list_files', { path: 'src', offset: 1, limit: 1 });
  expect(first.output + second.output).toContain('src/简短 demo.ts');
  const range = await call('read_file', { path: 'src/简短 demo.ts', startLine: 2, endLine: 3 });
  expect(range.output).toContain('2 | 二\n3 | 三');
  expect(range.output).not.toContain('四');
  expect((await create('src/z.ts', 'overwritten')).ok).toBe(false);
  expect(readFileSync(join(cwd, 'src/z.ts'), 'utf8')).toBe('Z');
  expect((await call('read_file', { path: 'src/z.ts', startLine: 2 })).ok).toBe(false);
  expect(approve).not.toHaveBeenCalled();
});
it.each([
  '../out',
  './../out',
  '/etc/passwd',
  'C:/path',
  'C:\\file',
  'dir//file',
  'a/./b',
  'a/.git/config',
  'a/.env.local',
  '.npmrc',
  'node_modules/tool/index.js',
  'credentials.json',
  'service-account.json',
  'id_ed25519',
  'app.key',
  'private.pem',
  'client-secret.yaml',
  'notes.db',
  'auth.json',
  'KEYSTORE',
  'subdir/CON.txt',
  'live.txt:stream',
  'app/.. /x',
  'a/\u202Etxt',
  'a/\0b',
  '．git/config',
])('rejects forbidden path %s', async (path) => {
  expect((await create(path)).ok).toBe(false);
  expect((await read(path)).ok).toBe(false);
  expect((await call('search_files', { path, query: 'x' })).ok).toBe(false);
});
it('does not follow intermediate links or disclose hard-linked data via lists or search', async () => {
  const privateFile = join(top, 'out');
  writeFileSync(privateFile, 'SENTINEL');
  linkSync(privateFile, join(cwd, 'hard.txt'));
  symlinkSync(top, join(cwd, 'portal'), process.platform === 'win32' ? 'junction' : 'dir');
  if (process.platform !== 'win32') symlinkSync(privateFile, join(cwd, 'link.txt'));
  writeFileSync(join(cwd, '.env'), 'SENTINEL');
  writeFileSync(join(cwd, 'credentials.json'), 'SENTINEL');
  writeFileSync(join(cwd, 'ok.txt'), 'Hello [A-Z]+');
  for (const path of ['hard.txt', 'portal/out', 'link.txt']) expect((await read(path)).ok).toBe(false);
  expect((await create('portal/leak')).ok).toBe(false);
  expect(existsSync(join(top, 'leak'))).toBe(false);
  expect((await call('list_files')).output).not.toMatch(/hard|portal|link|credentials|\.env/);
  expect((await call('search_files', { query: 'SENTINEL' })).output).not.toMatch(
    /SENTINEL|hard|portal|link|credentials|\.env/,
  );
  expect((await call('search_files', { query: '[a-z]+' })).output).toContain('ok.txt:1:');
  expect((await call('search_files', { query: 'hello', caseSensitive: true })).output).not.toContain('ok.txt');
});
it('refuses binary and oversized files and caps output without exposing continuations', async () => {
  writeFileSync(join(cwd, 'x'), Buffer.from([0, 1, 2]));
  expect((await read('x')).ok).toBe(false);
  writeFileSync(join(cwd, 'x'), Buffer.alloc(1048577, 65));
  expect((await read('x')).ok).toBe(false);
  writeFileSync(join(cwd, 'x'), ('a'.repeat(800) + '\n').repeat(400));
  const long = await read('x');
  expect(long.output.length).toBeLessThanOrEqual(8000);
  expect(long.output).toContain('startLine=');
  writeFileSync(
    join(cwd, 'x'),
    'ok\napi_key="sensitive-value"\nAuthorization: Bearer abcdefghijk\npostgres://bob:priv@localhost/db\nsecret=do-not-repeat',
  );
  const output = (await read('x')).output;
  expect(output).toContain('ok');
  expect(output).not.toMatch(/sensitive-value|abcdefghijk|bob:priv|do-not-repeat/);
  expect((await call('search_files', { query: 'sensitive-value' })).output).not.toContain('x:2');
  writeFileSync(join(cwd, 'x'), '-----BEGIN PRIVATE KEY-----\nvery-private\n-----END PRIVATE KEY-----');
  expect((await call('read_file', { path: 'x', startLine: 2 })).output).not.toContain('very-private');
});
it('prevents accidental overwrites and preserves CRLF, mode and literal replacement strings', async () => {
  const path = join(cwd, 'page.txt');
  writeFileSync(path, 'a\r\nb\r\nb\r\n');
  chmodSync(path, 0o755);
  expect((await edit('page.txt', 'a', 'new')).ok).toBe(false);
  await read('page.txt');
  expect((await edit('page.txt', 'b', 'x')).ok).toBe(false);
  expect((await edit('page.txt', 'missing', 'x')).ok).toBe(false);
  expect((await edit('page.txt', 'a\nb', '$&\n$1')).ok).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe('$&\r\n$1\r\nb\r\n');
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o755);
  expect((await edit('page.txt', '$&\n$1\nb\n', '')).ok).toBe(false);
});
it('rejects conflicts between sessions even if the requested snippet is unchanged', async () => {
  await create('f', 'aa bb');
  await read('f');
  const other = session;
  setup();
  await read('f');
  await edit('f', 'bb', 'cc');
  const result = await other.execute({ name: 'edit_file', arguments: { path: 'f', oldText: 'aa', newText: 'dd' } });
  expect(result.ok).toBe(false);
  expect(readFileSync(join(cwd, 'f'), 'utf8')).toBe('aa cc');
});
it('asks on every valid call, binds arguments to consent and never echoes denied content', async () => {
  setup('ask');
  approve.mockResolvedValueOnce(false);
  const result = await create('f', 'token=do-not-print');
  expect(result).toMatchObject({ ok: false, denied: true });
  expect(JSON.stringify(approve.mock.calls)).not.toContain('do-not-print');
  expect(existsSync(join(cwd, 'f'))).toBe(false);
  const args = { path: 'original', content: 'data' };
  approve.mockImplementationOnce(async () => {
    args.path = 'other';
    return true;
  });
  await call('create_file', args);
  await read('original');
  await call('list_files');
  await call('search_files', { query: 'data' });
  await edit('original', 'data', 'update');
  expect(approve).toHaveBeenCalledTimes(6);
  expect(readFileSync(join(cwd, 'original'), 'utf8')).toBe('update');
  expect(existsSync(join(cwd, 'other'))).toBe(false);
});
it('rejects replacement of the project or a parent directory while approving', async () => {
  setup('ask');
  mkdirSync(join(cwd, 'src'));
  approve.mockImplementationOnce(async () => {
    renameSync(join(cwd, 'src'), join(cwd, 'old'));
    symlinkSync(top, join(cwd, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  });
  expect((await create('src/danger')).ok).toBe(false);
  expect(existsSync(join(top, 'danger'))).toBe(false);
  approve.mockImplementationOnce(async () => {
    renameSync(cwd, cwd + '-old');
    mkdirSync(cwd);
    return true;
  });
  expect((await create('danger')).ok).toBe(false);
  expect(existsSync(join(cwd, 'danger'))).toBe(false);
});
it('does not resume after cancellation during a pending approval', async () => {
  setup('ask');
  let resolve!: (granted: boolean) => void;
  approve.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = create('late');
  expect((await create('parallel')).ok).toBe(false);
  controller.abort();
  expect((await pending).ok).toBe(false);
  resolve(true);
  expect(existsSync(join(cwd, 'late'))).toBe(false);
  expect((await create('after')).ok).toBe(false);
});

it('accepts directory paths as returned by listings, but never permits absolute or repeated separators', async () => {
  await create('src/a.ts', 'text');
  expect((await call('list_files', { path: './' })).output).toContain('src/');
  expect((await call('list_files', { path: 'src/' })).output).toContain('a.ts');
  expect((await call('search_files', { path: './src/', query: 'text' })).output).toContain('a.ts');
  for (const path of ['/', '//', 'src//', 'src/../']) expect((await call('list_files', { path })).ok).toBe(false);
});
it('requires another read after a successful mutation and rejects overlapping matches', async () => {
  await create('notes.txt', 'aaaa');
  expect((await edit('notes.txt', 'aaaa', 'b')).ok).toBe(false);
  await read('notes.txt');
  expect((await edit('notes.txt', 'aaa', 'x')).ok).toBe(false);
  expect((await edit('notes.txt', 'aaaa', 'full')).ok).toBe(true);
  expect((await edit('notes.txt', 'full', 'changed')).ok).toBe(false);
  expect(readFileSync(join(cwd, 'notes.txt'), 'utf8')).toBe('full');
});
it.skipIf(process.platform === 'win32')('preserves a read-only file instead of replacing its inode', async () => {
  const f = join(cwd, 'readonly.txt');
  writeFileSync(f, 'no edit');
  chmodSync(f, 0o444);
  await read('readonly.txt');
  expect((await edit('readonly.txt', 'no edit', 'changed')).ok).toBe(false);
  expect(readFileSync(f, 'utf8')).toBe('no edit');
});
it('never displays credentials in an approval path and closes on expired approval', async () => {
  setup('ask');
  approve.mockResolvedValueOnce(false);
  expect((await read('sk-testtokenhidden.txt')).denied).toBe(true);
  expect(JSON.stringify(approve.mock.calls)).not.toContain('sk-testtokenhidden');
  vi.useFakeTimers();
  try {
    approve.mockImplementationOnce(() => new Promise<boolean>(() => {}));
    const result = create('expired');
    await vi.advanceTimersByTimeAsync(120000);
    expect((await result).denied).toBe(true);
    expect(existsSync(join(cwd, 'expired'))).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
