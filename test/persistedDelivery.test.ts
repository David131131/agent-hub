import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHistoricalRunDetail, listHistoricalRuns } from '../desktop/electron/runs.js';
import { CorruptWorkspaceError, loadWorkspace, workspacePaths } from '../desktop/electron/workspaces.js';
import { emptyReport, type Delivery } from '../src/core/delivery.js';
import { tempDir } from './helpers.js';

let home: string, cwd: string, file: string;
const runId = '20261220-120000-abcd';
const report: Delivery = {
  outcome: 'completed', published: true, undoKey: 'undo',
  verification: emptyReport(),
  recovery: { beforeFiles: ['a'], undoFiles: ['b'] },
  reviewTaskIds: ['A'],
};

beforeEach(() => {
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  cwd = join(home, 'project');
  mkdirSync(cwd);
  mkdirSync(join(home, 'workspaces'));
  file = workspacePaths(cwd).current;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function run(delivery: unknown) {
  const logDir = join(home, 'runs', runId);
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd, plan: { tasks: [] } }));
  const result = JSON.stringify({ runId, logDir, mode: 'in-place', ok: true, results: [], delivery });
  const path = join(logDir, 'result.json');
  writeFileSync(path, result);
  return { path, result };
}

function chat(delivery: unknown, messageReport: unknown) {
  const message = { id: 'm', role: 'system', timestamp: 'now', content: '验收报告', runId, delivery: messageReport };
  const raw = JSON.stringify({ runId, delivery, messages: [message], liveTasks: [], runWarnings: [] });
  writeFileSync(file, raw);
  return raw;
}

it.each([
  { recovery: {} },
  { recovery: { beforeFiles: ['a'], undoFiles: 'b' } },
  { reviewTaskIds: 'B' },
  { candidate: {}, candidateDir: 'local' },
  { undoKey: ['invalid'] },
  { comparison: { mode: 'snapshot', base: 'a', head: 1 } },
])('keeps a malformed delivery out of history and a valid conversation (%j)', (bad) => {
  const { path, result } = run({ ...report, ...bad });
  chat(report, report);
  expect(listHistoricalRuns()[0]).toMatchObject({ unreadable: 'result.json', ok: null });
  expect(getHistoricalRunDetail(runId)).toBeNull();
  expect(readFileSync(path, 'utf8')).toBe(result);
  const saved = loadWorkspace(cwd)!;
  expect(saved.delivery).toEqual(report);
  expect(saved.messages[0].delivery).toEqual(report);
});

it.each(['board', 'message'])('preserves damaged %s reports for explicit conversation recovery', (where) => {
  const damaged = { ...report, recovery: {} };
  const raw = chat(where === 'board' ? damaged : report, where === 'message' ? damaged : report);
  expect(() => loadWorkspace(cwd)).toThrow(CorruptWorkspaceError);
  expect(readFileSync(file, 'utf8')).toBe(raw);
});

it('accepts an older report and reconciles it with a valid new report without stripping extra fields', () => {
  const previous = { outcome: 'pending', verification: emptyReport(), undoKey: 'old' };
  chat(previous, previous);
  expect(loadWorkspace(cwd)?.delivery).toEqual(previous);
  const latest = { ...report, extra: 'keep' };
  run(latest);
  expect(getHistoricalRunDetail(runId)?.result?.delivery).toEqual(latest);
  const saved = loadWorkspace(cwd)!;
  expect(saved.delivery).toEqual(latest);
  expect(saved.messages[0].delivery).toEqual(latest);
});
