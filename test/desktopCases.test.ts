import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeSchema, desktopCases } from '../desktop/electron/desktopChecks/cases.js';
import { MAX_SAVED_CASES } from '../desktop/src/shared/desktopCases.js';
import { projectKey } from '../src/core/projectIdentity.js';

let home: string;
let dir: string;
let path: string;
const first = {
  name: '账单搜索',
  steps: [
    { action: 'window' as const },
    { action: 'tab' as const, target: '账单' },
    { action: 'search' as const, expected: '结果' },
  ],
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hub-cases-'));
  vi.stubEnv('AGENT_HUB_HOME', home);
  dir = join(home, 'demo');
  mkdirSync(dir);
  path = join(home, 'desktop-cases', projectKey(dir) + '.json');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('keeps named plans separate from the original default plan and other projects', () => {
  const defaultPath = join(home, 'desktop-checks', projectKey(dir) + '.json');
  mkdirSync(join(home, 'desktop-checks'));
  writeFileSync(defaultPath, '{}');
  expect(desktopCases(dir)).toEqual([]);
  expect(existsSync(path)).toBe(false);
  const saved = desktopCases(dir, first);
  const second = { ...first, name: '图表检查' };
  desktopCases(dir, second);
  expect(desktopCases(dir)).toEqual([{ ...second, updatedAt: expect.any(Number) }, ...saved]);
  expect(readFileSync(defaultPath, 'utf8')).toBe('{}');
  renameSync(dir, dir + '-old');
  mkdirSync(dir);
  expect(desktopCases(dir)).toEqual([]);
  expect(() => desktopCases(dir, { name: first.name, remove: true, expectedUpdatedAt: saved[0].updatedAt })).toThrow(
    /变更/,
  );
  expect(existsSync(path)).toBe(true);
});

it('requires confirmation of the exact revision on overwrite and deletion, including same-millisecond edits', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1234);
  const [{ updatedAt }] = desktopCases(dir, first);
  expect(() => desktopCases(dir, first)).toThrow(/变更/);
  const newSteps = [{ action: 'window' as const }];
  const [next] = desktopCases(dir, { ...first, steps: newSteps, expectedUpdatedAt: updatedAt });
  expect(next.updatedAt).toBeGreaterThan(updatedAt);
  expect(() => desktopCases(dir, { ...first, expectedUpdatedAt: updatedAt })).toThrow(/变更/);
  expect(() => desktopCases(dir, { name: first.name, remove: true, expectedUpdatedAt: updatedAt })).toThrow(/变更/);
  expect(desktopCases(dir)).toEqual([next]);
  expect(desktopCases(dir, { name: first.name, remove: true, expectedUpdatedAt: next.updatedAt })).toEqual([]);
  expect(() => desktopCases(dir, { ...first, expectedUpdatedAt: next.updatedAt })).toThrow(/变更/);
});

it('blocks stale confirmation after removal and recreation if the machine clock has not advanced', () => {
  vi.spyOn(Date, 'now').mockReturnValue(7777);
  const [{ updatedAt }] = desktopCases(dir, first);
  const remove = { name: first.name, remove: true as const, expectedUpdatedAt: updatedAt };
  desktopCases(dir, remove);
  desktopCases(dir, first);
  expect(() => desktopCases(dir, remove)).toThrow(/变更/);
});

it('accepts only named steps, rejecting invisible aliases, runtime fields, arbitrary actions and unconfirmed removal', () => {
  expect(changeSchema.safeParse(first).success).toBe(true);
  for (const name of [
    '',
    '  ',
    '\u200b',
    '隐藏\u034f',
    '\u2800',
    '\u3164',
    '\u0301',
    'x\u202ey',
    'abc\n',
    'x\0',
    'e\u0301',
    '长'.repeat(49),
  ]) {
    expect(changeSchema.safeParse({ ...first, name }).success, JSON.stringify(name)).toBe(false);
  }
  for (const bad of [
    { ...first, permissions: 'full' },
    { ...first, capture: true },
    { ...first, runtimeId: 'id' },
    { ...first, remove: true },
    { name: first.name, remove: true },
    { ...first, steps: [] },
    { ...first, steps: [{ action: 'window', shot: 'img' }] },
    { ...first, steps: [{ action: 'window' }, { action: 'assert' }] },
    { ...first, steps: [{ action: 'window' }, { action: 'click', selector: '.any' }] },
    { ...first, steps: [...first.steps, ...first.steps] },
    { ...first, steps: [{ action: 'window' }, ...Array(8).fill({ action: 'scroll' })] },
  ])
    expect(changeSchema.safeParse(bad).success).toBe(false);
});

it('limits the count without dropping old cases, and still permits replacement when full', () => {
  for (let n = 0; n < MAX_SAVED_CASES; n++) desktopCases(dir, { ...first, name: String(n) });
  const saved = desktopCases(dir);
  expect(() => desktopCases(dir, first)).toThrow(/已保存/);
  expect(desktopCases(dir)).toEqual(saved);
  expect(
    desktopCases(dir, { name: saved[0].name, steps: first.steps, expectedUpdatedAt: saved[0].updatedAt }),
  ).toHaveLength(MAX_SAVED_CASES);
});

it('never overwrites damaged, duplicated, wrong-project or oversized stored records', () => {
  const [row] = desktopCases(dir, first);
  const project = projectKey(dir);
  for (const bad of [
    '{',
    '{}',
    ' '.repeat(256 * 1024 + 1),
    JSON.stringify({ project: 'another', cases: [row] }),
    JSON.stringify({ project, cases: [row, row] }),
    JSON.stringify({ project, cases: [{ ...row, capture: true }] }),
  ]) {
    writeFileSync(path, bad);
    expect(() => desktopCases(dir, { ...first, name: '新用例' })).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(bad);
  }
});

it.skipIf(process.platform === 'win32')('does not follow stored file links or a linked collection directory', () => {
  desktopCases(dir, first);
  const other = path + '.safe';
  renameSync(path, other);
  for (const link of [symlinkSync, linkSync]) {
    link(other, path);
    expect(() => desktopCases(dir, { ...first, name: '新用例' })).toThrow(/独立普通文件/);
    rmSync(path);
  }
  const folder = join(home, 'desktop-cases');
  renameSync(folder, folder + '-old');
  symlinkSync(folder + '-old', folder);
  expect(() => desktopCases(dir, first)).toThrow(/目录/);
});
