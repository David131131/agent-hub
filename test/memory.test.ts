import { beforeEach, it, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, symlinkSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Hub, ConfigSchema, normalizePlan } from '../src/core/index.js';
import { changeBook, emptyBook, selectMemory, type MemoryDraft } from '../src/core/memory.js';
import { readMemory, updateMemory, memoryFile, memoryContext } from '../src/core/memoryStore.js';
import { projectContextReader, readProjectContext } from '../src/core/context.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { MockAdapter, tempDir } from './helpers.js';

let dir: string, home: string;
beforeEach(() => {
  dir = tempDir();
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const draft = (text: string): MemoryDraft => ({ text, pinned: false, enabled: true, category: 'decision' });
const add = (text: string, revision = 0) => ({ revision, action: { type: 'save' as const, value: draft(text) } });

it('persists only explicit changes privately by real project path, guarded by revision and id', () => {
  const other = tempDir();
  expect(readMemory(dir)).toEqual(emptyBook());
  expect(existsSync(memoryFile(dir))).toBe(false);
  const first = updateMemory(dir, add('  使用 SQLite  '));
  expect(first.items[0].text).toBe('使用 SQLite');
  expect(memoryFile(dir).startsWith(home)).toBe(true);
  expect(readMemory(other)).toEqual(emptyBook());
  expect(() => updateMemory(dir, add('stale'))).toThrow('更新');
  expect(() => updateMemory(dir, add('使用  sqlite', 1))).toThrow('已保存在');
  expect(() => updateMemory(dir, { revision: 1, action: { type: 'remove', id: randomUUID() } })).toThrow();
  const id = first.items[0].id;
  updateMemory(dir, {
    revision: 1,
    action: { type: 'save', id, value: { ...draft('本地首选 SQLite'), pinned: true } },
  });
  expect(readMemory(dir).items).toMatchObject([{ id, text: '本地首选 SQLite', pinned: true }]);
  updateMemory(dir, { revision: 2, action: { type: 'remove', id } });
  expect(readMemory(dir)).toEqual({ revision: 3, enabled: true, items: [] });
  expect(readFileSync(memoryFile(dir), 'utf8')).not.toContain('SQLite');
});

it('does not send the prior project memory to a new checkout reusing its path', () => {
  updateMemory(dir, add('old project only'));
  const previous = join(tempDir(), 'previous');
  renameSync(dir, previous);
  mkdirSync(dir);
  expect(readMemory(dir)).toEqual(emptyBook());
});

it('rejects credentials, empty or oversized text, unsafe IPC arguments and extra records', () => {
  for (const text of [
    ' ',
    'a'.repeat(401),
    'sk-test123456789',
    '密码：example',
    'Bearer example1234',
    'github_pat_abcdefghijklmnopq',
    'token=example',
  ]) {
    expect(() => validateIpc('hub:changeMemory', [dir, add(text)])).toThrow();
    expect(() => updateMemory(dir, add(text))).toThrow();
  }
  expect(() => validateIpc('hub:changeMemory', [dir, { ...add('valid'), file: 'injected' }])).toThrow();
  validateIpc('hub:changeMemory', [dir, add('前端使用简体中文')]);
  expect(existsSync(memoryFile(dir))).toBe(false);
  let book = emptyBook();
  for (let i = 0; i < 100; i++) book = changeBook(book, add('content ' + i, i), randomUUID);
  expect(() => changeBook(book, add('too many', 100), randomUUID)).toThrow('100');
});

it('prioritizes pinned and relevant items, skips disabled and never truncates or exceeds context budget', () => {
  let book = emptyBook();
  for (const text of [
    '请使用日历控件',
    'pin',
    'secret disabled',
    'SQLite 存储引擎',
    ...Array.from({ length: 12 }, (_, i) => 'note ' + i),
  ]) {
    const change = add(text, book.revision);
    change.action.value.pinned = text === 'pin';
    change.action.value.enabled = text !== 'secret disabled';
    book = changeBook(book, change, randomUUID);
  }
  const picked = selectMemory(book, '修复日历控件 sqlite disabled');
  expect(picked).toHaveLength(8);
  expect(picked.slice(0, 3).map((i) => i.text)).toEqual(['pin', '请使用日历控件', 'SQLite 存储引擎']);
  expect(picked.every((i) => i.enabled)).toBe(true);
  expect(selectMemory(book, '', 4)).toEqual([]);
  expect(selectMemory({ ...book, enabled: false }, '')).toEqual([]);
  updateMemory(dir, add('text\n次要内容'));
  writeFileSync(join(dir, 'README.md'), 'hello'.repeat(1000));
  for (const size of [1, 50, 240, 500]) expect(readProjectContext(dir, size).length).toBeLessThanOrEqual(size);
  expect(readProjectContext(dir, 500)).toContain('text 次要内容');
});

it('ranks each task independently against one stable project context for the whole batch', () => {
  updateMemory(dir, add('界面使用中文标点'));
  updateMemory(dir, add('存储引擎 sqlite', 1));
  const contextFor = projectContextReader(dir, 2800);
  updateMemory(dir, { revision: 2, action: { type: 'toggle', enabled: false } });
  const ui = contextFor('界面样式').text;
  const db = contextFor('sqlite').text;
  expect(ui.indexOf('界面使用')).toBeLessThan(ui.indexOf('存储引擎'));
  expect(db.indexOf('存储引擎')).toBeLessThan(db.indexOf('界面使用'));
  expect(readProjectContext(dir)).toBe('');
});

it('survives corrupt storage without leaking it into prompts or overwriting the original', () => {
  updateMemory(dir, add('example'));
  const file = memoryFile(dir);
  writeFileSync(file, 'bad content');
  expect(() => readMemory(dir)).toThrow('原文件已保留');
  expect(() => updateMemory(dir, add('replace'))).toThrow('原文件已保留');
  expect(memoryContext(dir, '', 1000)).toBe('');
  expect(readFileSync(file, 'utf8')).toBe('bad content');
});

it('refuses a redirected memory folder even for the first write', () => {
  const other = tempDir();
  symlinkSync(other, join(home, 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => updateMemory(dir, add('secret'))).toThrow();
});

it('uses fresh memory across conversations, planning, direct execution, workers and review without extra calls', async () => {
  const claude = new MockAdapter('claude', (_, o) =>
    o.schema ? { structured: { reply: 'ok', plan: null } } : { text: 'done' },
  );
  const open = (path: string) =>
    Hub.open(path, {
      config: ConfigSchema.parse({ enabledAgents: ['claude'], reviewer: 'claude' }),
      adapters: { claude },
    });
  const hub = await open(dir);
  await hub.chat('hello');
  expect(claude.calls[0].opts.systemPrompt).not.toContain('用户确认的项目记忆');
  const text = '页面尺寸固定 1260 px';
  updateMemory(dir, add(text));
  await hub.chat('请确认尺寸');
  expect(claude.calls[1].opts.systemPrompt).toContain(text);
  const fresh = await open(dir);
  await fresh.chat('新对话');
  expect(claude.calls[2].opts.systemPrompt).toContain(text);
  await fresh.lead.direct('直接检查', new AbortController().signal, () => {});
  expect(claude.calls[3].opts.systemPrompt).toContain(text);
  const plan = normalizePlan({
    tasks: [{ id: 'page', type: 'frontend', title: '页面', instructions: '检查布局' }],
  }).plan!;
  const { run } = await fresh.execute(plan, { review: true });
  const log = readFileSync(join(run.logDir, 'page-claude.log'), 'utf8');
  expect(log).not.toContain(text);
  expect(log).toContain('已省略项目记忆');
  expect(claude.calls.find((c) => c.opts.usageTag?.kind === 'task')?.prompt).toContain(text);
  expect(claude.calls.find((c) => c.opts.usageTag?.kind === 'review')?.prompt).toContain(text);
  updateMemory(dir, { revision: 1, action: { type: 'toggle', enabled: false } });
  await hub.chat('再次询问');
  expect(claude.calls.at(-1)?.opts.systemPrompt).not.toContain(text);
  updateMemory(dir, { revision: 2, action: { type: 'toggle', enabled: true } });
  await (await open(tempDir())).chat('other');
  expect(claude.calls.at(-1)?.opts.systemPrompt).not.toContain(text);
  expect(claude.calls).toHaveLength(8);
});
