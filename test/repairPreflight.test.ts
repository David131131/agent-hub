import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectKey } from '../src/core/projectIdentity.js';
import { checkBudget, saveUsageSettings, usageFolder } from '../src/core/usageStore.js';
import type { DesktopCheck } from '../desktop/src/shared/desktopChecks.js';
import type { RepairOffer, RepairPreflight, RepairRecord } from '../desktop/src/shared/repairs.js';
import { RepairCenter } from '../desktop/electron/desktopChecks/repairCenter.js';
import { rememberReplay, replayErrorStage } from '../desktop/electron/desktopChecks/preflight.js';

// Real scope, budgets and persistence. Never start a CLI, application or network request.
const mock = vi.hoisted(() => ({
  confirm: vi.fn(), inspect: vi.fn(), env: vi.fn(), work: vi.fn(), recipients: vi.fn(),
}));
vi.mock('../desktop/node_modules/electron/index.js', () => ({ dialog: { showMessageBox: mock.confirm } }));
vi.mock('../src/core/desktopRepair.js', () => ({
  inspectRepairSource: mock.inspect, makeRepairCandidate: mock.work,
}));
vi.mock('../desktop/electron/desktopChecks/distribution.js', () => ({ inspectReplayEnvironment: mock.env }));
vi.mock('../desktop/electron/desktopChecks/repairWorker.js', () => ({
  checkedRecipient: (_: unknown, record: RepairRecord) => checkBudget(record.dir),
  repairGoal: () => 'case', recipients: mock.recipients,
}));

let home: string;
let dir: string;
let center: RepairCenter;
let report: DesktopCheck;
let origin: string | undefined;
let source: { key: string; ref: string; head: string; base: string };
const environment = (mode: RepairPreflight['mode'] = 'automatic', fingerprint = 'a') => ({
  preflight: { mode, message: mode === 'manual' ? '需要本机依赖' : '已检查', dependencyCount: 2 },
  fingerprint,
});
const prepare = () => center.prepare({ dir, checkId: report.id, selected: [0] });
const start = (offer: RepairOffer, manualOnly?: boolean) =>
  center.start({ dir, agent: 'codex', token: offer.token, manualOnly });
beforeEach(async () => {
  vi.resetAllMocks();
  home = mkdtempSync(join(tmpdir(), 'repair-offer-'));
  vi.stubEnv('AGENT_HUB_HOME', home);
  dir = join(home, 'app');
  mkdirSync(dir);
  source = { key: projectKey(dir), ref: 'refs/heads/main', head: 'b'.repeat(40), base: 'b'.repeat(40) };
  mock.inspect.mockImplementation(async () => ({ ...source }));
  mock.env.mockResolvedValue(environment());
  mock.confirm.mockResolvedValue({ response: 0 });
  mock.recipients.mockReturnValue([{ id: 'codex', images: true, label: 'Codex' }]);
  report = { id: randomUUID(), dir, phase: 'failed', message: 'failed', steps: [{ action: 'window', state: 'failed' }],
    startedAt: 1, endedAt: 2, capture: false, runtimeId: '' };
  const sessions = {
    states: [{ path: dir, conversationId: 'chat' }], previewRoot: () => dir, assertFree() {},
    withIdleProject: (_dir: string, action: () => unknown) => action(),
    repairContext: () => ({ retain() {} }),
  };
  const host = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false };
  const checks = { repairInput: () => ({ report, origin }) };
  center = new RepairCenter(sessions as never, {} as never, checks as never, () => host as never);
  origin = await center.origin({ dir });
});
afterEach(async () => {
  await center.stopAll();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('inspects the checked project without approval or dispatch and never trusts a client mode', async () => {
  const offer = await prepare();
  expect(offer.preflight).toEqual(environment().preflight);
  expect(offer).not.toHaveProperty('fingerprint');
  expect(() => start(offer, true)).toThrow();
  expect(() => start(offer)).toThrow();
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.work).not.toHaveBeenCalled();
});
it('requires a separate manual choice, still asks the user and does not charge a refusal', async () => {
  mock.env.mockResolvedValue(environment('manual'));
  const offer = await prepare();
  expect(offer.reason).toBeUndefined();
  expect(() => start(offer)).toThrow();
  const row = start(await prepare(), true);
  await vi.waitFor(() => expect(row.phase).toBe('stopped'));
  expect(mock.confirm.mock.calls[0][1].detail).toMatch(/手动/);
  expect(mock.work).not.toHaveBeenCalled();
});
it('returns a non-actionable result for a report captured before a Git origin was available', async () => {
  origin = undefined;
  mock.inspect.mockClear();
  const offer = await prepare();
  expect(offer).toMatchObject({ token: '', preflight: { mode: 'stale' }, agents: [] });
  expect(mock.inspect).not.toHaveBeenCalled();
  expect(mock.env).not.toHaveBeenCalled();
  expect(() => start(offer)).toThrow();
});
it('blocks a replaced source with no actionable token or environment access', async () => {
  source.head = 'c'.repeat(40);
  const offer = await prepare();
  expect(offer.preflight?.mode).toBe('stale');
  expect(offer.reason).toBeTruthy();
  expect(() => start(offer)).toThrow();
  expect(mock.env).not.toHaveBeenCalled();
});
it('rejects an environment replacement inside the native confirmation', async () => {
  mock.confirm.mockImplementation(async () => {
    mock.env.mockResolvedValue(environment('automatic', 'changed'));
    return { response: 1 };
  });
  const row = start(await prepare());
  await vi.waitFor(() => expect(row.phase).toBe('incomplete'));
  expect(row.message).toMatch(/环境|依赖/);
  expect(mock.work).not.toHaveBeenCalled();
});
it('rechecks a repaired candidate, preserves it on cancellation and never dispatches again for a dependency issue', async () => {
  mock.confirm.mockResolvedValue({ response: 1 });
  mock.work.mockImplementation(async () => {
    mock.env.mockResolvedValue(environment('manual', 'new-required-module'));
    return { head: source.head, files: ['package.json'] };
  });
  const row = start(await prepare());
  await vi.waitFor(() => expect(row.phase).toBe('ready'));
  expect(row.preflight?.mode).toBe('manual');
  expect(row.candidateId).toBe(row.id);
  const stopped = center.replay({ dir }, row.id, true);
  await center.control({ dir }, row.id, 'stop');
  expect(stopped.preflight?.mode).not.toBe('stale');
  expect(stopped.attempts?.[0]).toMatchObject({ stage: 'cancelled', phase: 'stopped' });
  const retry = center.replay({ dir }, row.id, false);
  await vi.waitFor(() => expect(retry.phase).toBe('incomplete'));
  expect(retry.attempts?.[1]).toMatchObject({ stage: 'preflight', passed: 0 });
  expect(retry.canReplay).toBe(true);
  expect(mock.work).toHaveBeenCalledTimes(1);
});
it('distinguishes invalid, exhausted and unlimited budgets without reserving on prepare', async () => {
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'balanced' });
  expect((await prepare()).remaining).toBe(1);
  expect((await prepare()).remaining).toBe(1);
  writeFileSync(join(usageFolder(dir), 'settings.json'), 'broken');
  const invalid = await prepare();
  expect(invalid.reason).toMatch(/预算/);
  expect(() => start(invalid)).toThrow();
  saveUsageSettings(dir, { dailyLimit: 0, mode: 'balanced' });
  expect((await prepare()).reason).toBeUndefined();
  expect(mock.work).not.toHaveBeenCalled();
});

it('rechecks a shared daily allowance consumed during approval', async () => {
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'balanced' });
  mock.confirm.mockImplementation(async () => {
    const now = new Date();
    const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    const folder = join(usageFolder(dir), today);
    mkdirSync(folder);
    writeFileSync(join(folder, '1.json'), '{}');
    return { response: 1 };
  });
  const row = start(await prepare());
  await vi.waitFor(() => expect(row.phase).toBe('incomplete'));
  expect(row.message).toMatch(/预算/);
  expect(mock.work).not.toHaveBeenCalled();
  const next = await prepare();
  expect(next.remaining).toBe(0);
  expect(() => start(next)).toThrow();
});
it('never dispatches a late approval after hiding the main window', async () => {
  mock.confirm.mockImplementation(async () => {
    center.interruptInteractive();
    return { response: 1 };
  });
  const row = start(await prepare());
  await vi.waitFor(() => expect(row.phase).toBe('stopped'));
  expect(row.message).toContain('隐藏');
  expect(mock.work).not.toHaveBeenCalled();
});
it('never forwards a fingerprint or raw credential from the local inspection', async () => {
  mock.env.mockResolvedValue({
    fingerprint: 'do-not-export',
    preflight: {mode: 'manual', issues: ['password=abc12345'], message: 'Bearer abc12345', absolute: home },
  });
  const offer = await prepare();
  expect(JSON.stringify(offer)).not.toMatch(/abc12345|do-not-export|absolute/);
});
it('limits history, redacts text and distinguishes runtime failures from failed assertions', async () => {
  const row = start(await prepare());
  await vi.waitFor(() => expect(row.phase).toBe('stopped'));
  row.phase = 'incomplete';
  row.message = 'secret=test-private';
  for (let i = 0; i < 8; i++) rememberReplay(row, { startedAt: i, stage: 'window', total: 1 });
  expect(row.attempts?.map(a => a.startedAt)).toEqual([2, 3, 4, 5, 6, 7]);
  expect(JSON.stringify(row.attempts)).not.toContain('test-private');
  expect(replayErrorStage({code:'dependency'}, 'launch')).toBe('preflight');
  expect(replayErrorStage({code:'window'}, 'launch')).toBe('window');
  expect(replayErrorStage({code:'cancelled'}, 'check')).toBe('cancelled');
  expect(replayErrorStage(new Error(), 'check')).toBe('check');
});
