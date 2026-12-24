import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { RepairStore, summary, type StoredRepair } from '../desktop/electron/desktopChecks/repairStore.js';
import { repairGoal } from '../desktop/electron/desktopChecks/repairWorker.js';
const runId = '20261220-010101-bcde';
const key = 'a'.repeat(64);
const base = 'b'.repeat(40);
let home: string, file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hub-records-'));
  file = join(home, 'desktop-repairs', key + '.json');
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { force: true, recursive: true });
});

function row(): StoredRepair {
  const before = summary({
    dir: home,
    id: randomUUID(),
    runtimeId: 'private-runtime',
    phase: 'failed',
    capture: true,
    message: 'password=badsecret',
    startedAt: 1,
    endedAt: 3,
    steps: [
      { action: 'window', state: 'passed', shot: 'private-image' },
      { action: 'tab', state: 'passed', target: '账单', actual: 'ignored detail' },
      { action: 'search', state: 'failed', expected: '测试明细', actual: 'Authorization: Bearer badsecret' },
      { action: 'assert', state: 'skipped', expected: '无需发送后续断言' },
    ],
  });
  return {
    source: { key, ref: 'refs/heads/main', head: base, base },
    record: {
      dir: home,
      id: runId,
      conversationId: 'one',
      agent: 'codex',
      startedAt: 3,
      updatedAt: 3,
      sourceHead: base,
      selected: [2],
      before,
      files: [],
      phase: 'repairing',
      message: '进行中',
      canReplay: false,
      canReview: false,
    },
  };
}
it('retains the useful prefix without credentials, runtime handles, evidence or unrelated text', () => {
  const item = row();
  new RepairStore().put(item);
  expect(readFileSync(file, 'utf8')).not.toMatch(/badsecret|private-runtime|private-image/);
  const prompt = repairGoal(item.record);
  expect(prompt).toContain('账单');
  expect(prompt).toContain('测试明细');
  expect(prompt).not.toMatch(/badsecret|private-runtime|private-image|ignored detail|无需发送/);
});
it('turns interrupted work into a recoverable summary only, never a new authorization', () => {
  const item = row();
  Object.assign(item.record, { candidateId: runId, head: 'c'.repeat(40), phase: 'checking' });
  new RepairStore().put(item);
  const store = new RepairStore();
  const record = store.rows(key).get(runId)?.record;
  expect(record).toMatchObject({
    phase: 'incomplete',
    canReplay: true,
    candidateId: runId,
    before: { runtimeId: '', capture: false },
  });
  expect(store.rows('d'.repeat(64)).size).toBe(0);
  store.remove(key, runId);
  expect(new RepairStore().rows(key).size).toBe(0);
});
it('persists only bounded replay histories with the real prefix length and complete pass counts', () => {
  const item = row();
  Object.assign(item.record, { candidateId: runId, head: 'd'.repeat(40), phase: 'ready' });
  const pass = {
    startedAt: 4, endedAt: 5, phase: 'passed' as const, stage: 'check' as const,
    total: 3, passed: 3, partial: true, message: '所选范围复验通过',
  };
  item.record.attempts = [pass, { ...pass, total: 4, passed: 4, partial: false }];
  new RepairStore().put(item);
  expect(new RepairStore().rows(key).get(runId)?.record.attempts).toEqual(item.record.attempts);
  for (const attempts of [
    Array(7).fill(pass), [{ ...pass, partial: false }], [{ ...pass, passed: 2 }],
    [{ ...pass, stage: 'launch' }], [{ ...pass, endedAt: 1 }], [{ ...pass, shot: 'private' }],
  ]) {
    writeFileSync(file, JSON.stringify([{ ...item, record: { ...item.record, attempts } }]));
    expect(() => new RepairStore().rows(key)).toThrow(/记录异常/);
  }
});
it('refuses corrupted files before loading or rewriting them', () => {
  const store = new RepairStore();
  store.put(row());
  writeFileSync(file, 'broken');
  expect(() => store.remove(key, runId)).toThrow();
  expect(() => new RepairStore().rows(key)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('broken');
});
it.skipIf(process.platform === 'win32')('never follows a redirected repair storage directory', () => {
  const other = join(home, 'elsewhere');
  mkdirSync(other);
  symlinkSync(other, join(home, 'desktop-repairs'));
  expect(() => new RepairStore().put(row())).toThrow();
});
it('rejects a mismatched version, forged records and selection of a passed step', () => {
  const store = new RepairStore();
  const item = row();
  item.record.sourceHead = 'c'.repeat(40);
  expect(() => store.put(item)).toThrow();
  item.record.sourceHead = base;
  item.record.before.steps[1].shot = 'stale';
  expect(() => store.put(item)).toThrow();
  delete item.record.before.steps[1].shot;
  item.record.selected = [1];
  expect(() => store.put(item)).toThrow();
});
const uuid = randomUUID();
it('accepts only source identifiers and the fixed choices over the renderer bridge', () => {
  const apply = (name: string, ...args: unknown[]) => validateIpc('hub:' + name, args);
  const ok = { dir: '/fixture', checkId: uuid, selected: [2] };
  apply('prepareDesktopRepair', ok);
  apply('startDesktopRepair', { dir: ok.dir, token: uuid, agent: 'codex', attachIndex: 2 });
  apply('startDesktopRepair', { dir: ok.dir, token: uuid, agent: 'codex', manualOnly: true });
  expect(() => apply('startDesktopRepair', { dir: ok.dir, token: uuid, agent: 'codex', manualOnly: 'yes' })).toThrow();
  expect(() => apply('startDesktopRepair', { dir: ok.dir, token: uuid, agent: 'codex', preflight: { mode: 'automatic' } })).toThrow();
  apply('replayDesktopRepair', { dir: ok.dir }, runId, false);
  apply('browserReplay', ok.dir, { save: uuid });
  apply('desktopCases', ok.dir, { name: '查询', steps: [{ action: 'window' }] });
  expect(() => apply('prepareDesktopRepair', { ...ok, selected: [2, 2] })).toThrow();
  expect(() => apply('prepareDesktopRepair', { ...ok, selected: [] })).toThrow();
  expect(() => apply('startDesktopRepair', { dir: ok.dir, token: uuid, agent: 'codex', images: ['path'] })).toThrow();
  expect(() => apply('replayDesktopRepair', { dir: ok.dir, steps: [] }, runId, false)).toThrow();
  expect(() => apply('controlDesktopRepair', { dir: ok.dir }, runId, 'accept')).toThrow();
  expect(() => apply('browserReplay', ok.dir, { save: uuid, vision: true })).toThrow();
  expect(() => apply('desktopCases', ok.dir, { name: '查询', steps: [{ action: 'window' }], capture: true })).toThrow();
});
