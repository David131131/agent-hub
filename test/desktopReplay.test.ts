import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  replaySteps,
  startReplay,
  waitReplayClosed,
  type ReplayOptions,
} from '../desktop/electron/desktopChecks/replay.js';
import { distributionFile, trackedPaths } from '../desktop/electron/desktopChecks/distribution.js';
import { trialCopy } from '../desktop/electron/trialCopy.js';
import type { DesktopCheck, DesktopStep } from '../desktop/src/shared/desktopChecks.js';
import type { RuntimeStatus } from '../desktop/src/shared/runtime.js';
import { git, makeRepo } from './helpers.js';

const before: DesktopStep[] = [
  { action: 'window', state: 'passed' },
  { action: 'tab', target: '账单', state: 'passed', shot: 'discard' },
  { action: 'search', expected: '测试结果', state: 'failed', elapsedMs: 500, actual: 'not forwarded' },
  { action: 'assert', expected: '后续步骤', state: 'skipped' },
];
const projects: string[] = [];
const repo = () => {
  const root = realpathSync(makeRepo());
  projects.push(root);
  return root;
};
afterEach(() => {
  for (const root of projects.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('preserves a fresh prefix and does not transfer old evidence, result, or authorization', () => {
  const actual = replaySteps(before, [2]);
  expect(actual).toEqual([
    { action: 'window' },
    { action: 'tab', target: '账单' },
    { action: 'search', expected: '测试结果' },
  ]);
  expect(replaySteps(before, [])).toEqual([...actual, { action: 'assert', expected: '后续步骤' }]);
  actual[1].target = 'changed';
  expect(before[1].target).toBe('账单');
  expect(replaySteps([...before, { action: 'assert', expected: 'more', state: 'failed' }], [4, 2])).toHaveLength(5);
});
it.each([[0], [1], [3], [-1], [4], [2, 2], [2.1], [NaN]].map((selection) => ({ selection })))(
  'refuses invalid failed indexes $selection',
  ({ selection }) => {
    expect(() => replaySteps(before, selection)).toThrow();
  },
);
it('validates the original plan, including the part outside a prefix', () => {
  expect(() => replaySteps([...before, { action: 'search', state: 'skipped' }], [2])).toThrow();
  expect(() => replaySteps(before.slice(1), [])).toThrow();
});

function setup() {
  const ac = new AbortController();
  const options: ReplayOptions = {
    dir: '/offline',
    runId: '20261220-123456-1234',
    signal: ac.signal,
    steps: replaySteps(before, [2]),
    capture: false,
    validate: vi.fn(async () => {}),
  };
  const state: RuntimeStatus = {
    id: 'owned',
    kind: 'electron',
    phase: 'running',
    window: 'ready',
    web: false,
    logs: [],
  };
  const report: DesktopCheck = {
    dir: options.dir,
    runId: options.runId,
    steps: before.slice(0, 3),
    runtimeId: state.id,
    id: 'report',
    phase: 'confirming',
    startedAt: 1,
    message: '',
    capture: false,
  };
  const trials = { startDesktopReplay: vi.fn(() => state), status: vi.fn(() => state), stop: vi.fn(async () => {}) };
  const center = { start: vi.fn(() => report), status: vi.fn(() => report), control: vi.fn(async () => report) };
  return { ac, options, state, report, trials, center, start: () => startReplay(trials, center, options) };
}

it('never launches an aborted or stale replay or a request without a candidate', async () => {
  const { start, options, ac, trials } = setup();
  const saved = options.runId;
  options.runId = '';
  await expect(start()).rejects.toThrow();
  options.runId = saved;
  options.validate = async () => {
    throw Error('stale');
  };
  await expect(start()).rejects.toThrow('stale');
  ac.abort();
  await expect(start()).rejects.toThrow();
  expect(trials.startDesktopReplay).not.toHaveBeenCalled();
  expect(trials.stop).not.toHaveBeenCalled();
});
it('does not close another trial when the manager refuses a second launch', async () => {
  const { start, trials } = setup();
  trials.startDesktopReplay.mockImplementation(() => {
    throw Error('busy');
  });
  await expect(start()).rejects.toThrow('busy');
  expect(trials.stop).not.toHaveBeenCalled();
});
it('waits for the bound window and preserves the approved plan against late mutations', async () => {
  const { start, state, trials, center, report, options } = setup();
  state.window = 'waiting';
  const pending = start();
  await vi.waitFor(() => expect(trials.status).toHaveBeenCalled());
  expect(center.start).not.toHaveBeenCalled();
  options.steps[2].expected = 'other';
  state.window = 'ready';
  expect(await pending).toBe(report);
  expect(center.start).toHaveBeenCalledWith({
    dir: options.dir,
    runId: options.runId,
    runtimeId: 'owned',
    steps: replaySteps(before, [2]),
    capture: false,
  });
  report.phase = 'manual';
  await vi.waitFor(() => expect(center.status.mock.calls.length).toBeGreaterThan(1));
  expect(trials.stop).not.toHaveBeenCalled();
  report.phase = 'passed';
  report.endedAt = 10;
  await vi.waitFor(() => expect(trials.stop).toHaveBeenCalledWith('owned'));
  expect(center.control).not.toHaveBeenCalled();
});
it.each(['failed', 'exited', 'stopped', 'stopping'] as const)(
  'cleans an early %s without scheduling a check',
  async (phase) => {
    const { start, state, center, trials } = setup();
    state.phase = phase;
    await expect(start()).rejects.toThrow();
    expect(center.start).not.toHaveBeenCalled();
    expect(trials.stop).toHaveBeenCalledWith('owned');
  },
);
it('fails closed on unconfirmed windows or missing dependencies without leaking raw logs', async () => {
  const missing = setup();
  missing.state.logs = ['Error: Cannot find module /private/fixture'];
  await expect(missing.start()).rejects.toThrow(/缺少其他运行依赖/);
  expect(missing.center.start).not.toHaveBeenCalled();
  const manual = setup();
  manual.state.window = 'manual';
  await expect(manual.start()).rejects.toThrow('唯一窗口');
  expect(manual.center.start).not.toHaveBeenCalled();
});
it('rejects a stale candidate after readiness, before the second approval', async () => {
  const { start, options, center, trials } = setup();
  vi.mocked(options.validate).mockResolvedValueOnce().mockRejectedValueOnce(Error('changed'));
  await expect(start()).rejects.toThrow('changed');
  expect(center.start).not.toHaveBeenCalled();
  expect(trials.stop).toHaveBeenCalledWith('owned');
});
it('aborts before binding and never starts a check on a late window', async () => {
  const { start, ac, trials, state, center } = setup();
  state.window = 'waiting';
  const pending = start();
  await vi.waitFor(() => expect(trials.status).toHaveBeenCalled());
  ac.abort();
  state.window = 'ready';
  await expect(pending).rejects.toThrow();
  expect(trials.stop).toHaveBeenCalledTimes(1);
  expect(center.start).not.toHaveBeenCalled();
});
it('revokes a pending authorization or manual handoff before closing only the owned runtime', async () => {
  const { start, ac, trials, center, report } = setup();
  await start();
  report.phase = 'manual';
  ac.abort();
  await vi.waitFor(() => expect(trials.stop).toHaveBeenCalledTimes(1));
  expect(center.control).toHaveBeenCalledWith(report.id, 'stop');
  expect(trials.stop).toHaveBeenCalledWith('owned');
  expect(center.control.mock.invocationCallOrder[0]).toBeLessThan(trials.stop.mock.invocationCallOrder[0]);
});
it('releases the runtime if a confirmation or the report itself disappears', async () => {
  const refusal = setup();
  refusal.center.start.mockImplementation(() => {
    throw Error('declined');
  });
  await expect(refusal.start()).rejects.toThrow('declined');
  expect(refusal.trials.stop).toHaveBeenCalledTimes(1);
  const missing = setup();
  missing.center.status.mockImplementation(() => {
    throw Error('forgotten');
  });
  await missing.start();
  await vi.waitFor(() => expect(missing.trials.stop).toHaveBeenCalledTimes(1));
});

it('selects only tracked project files and only Electron distribution files from the donor', async () => {
  const source = repo(),
    project = repo(),
    signal = new AbortController().signal;
  const dir = join(project, 'node_modules', 'electron');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'path.txt'), 'fixture');
  writeFileSync(join(dir, 'dist', 'version'), '1.0.0');
  writeFileSync(join(dir, 'dist', 'unrelated.js'), 'ignore');
  writeFileSync(join(dir, 'install.js'), 'ignore');
  writeFileSync(join(source, 'not-tracked.js'), 'ignore');
  writeFileSync(join(source, '.env'), 'ignore');
  mkdirSync(join(source, 'node_modules', 'electron'), { recursive: true });
  writeFileSync(join(source, 'node_modules', 'electron', 'path.txt'), 'wrong package');
  if (process.platform !== 'win32') symlinkSync(join(source, '.env'), join(dir, 'package.json'));
  const tracked = await trackedPaths(source, git(source, 'rev-parse', 'HEAD'), signal);
  const copy = await trialCopy(source, signal, true, {
    tracked,
    installation: { project, source, version: '1.0.0', entry: 'main.cjs', validate: async () => {} },
  });
  try {
    expect(readFileSync(join(copy.target, 'node_modules/electron/path.txt'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(copy.target, 'README.md'), 'utf8')).toBe('# test\n');
    for (const path of [
      '.git',
      '.env',
      'not-tracked.js',
      'node_modules/electron/dist/unrelated.js',
      'node_modules/electron/install.js',
      'node_modules/electron/package.json',
    ])
      expect(existsSync(join(copy.target, path))).toBe(false);
  } finally {
    await copy.release();
  }
  expect(existsSync(copy.target)).toBe(false);
});
it('does not accept arbitrary resource overrides, paths or tracked dependency directories', async () => {
  const root = repo();
  for (const path of [
    'install.js',
    'dist/resources/app.asar',
    'dist/resources/app/index.js',
    '../path.txt',
    'dist/Electron.app/Contents/Resources/app.asar',
    'dist/Electron.app/Contents/MacOS/injected',
    'dist/../version',
  ])
    expect(distributionFile(path)).toBe(false);
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'index.js'), 'blocked');
  git(root, 'add', '-f', 'node_modules');
  git(root, 'commit', '-m', 'unexpected dependency');
  const signal = new AbortController().signal;
  await expect(trackedPaths(root, git(root, 'rev-parse', 'HEAD'), signal)).rejects.toThrow('依赖目录');
  await expect(trackedPaths(root, '--not-a-version', signal)).rejects.toThrow();
});

it('does not release the coordinator before cleanup finishes, even after an abort', async () => {
  const { ac, start, trials } = setup();
  let resolve!: () => void;
  const cleanup = new Promise<void>((done) => {
    resolve = done;
  });
  trials.stop.mockImplementation(async () => cleanup);
  const report = await start();
  ac.abort();
  const released = vi.fn();
  const closed = waitReplayClosed({ ...report }).then(released);
  await vi.waitFor(() => expect(trials.stop).toHaveBeenCalledTimes(1));
  expect(released).not.toHaveBeenCalled();
  resolve();
  await closed;
  expect(released).toHaveBeenCalledTimes(1);
  await waitReplayClosed(report);
});
it('checks the entire temporary copy at approval, including nested assets and new files', async () => {
  const project = repo(),
    source = repo();
  const dir = join(project, 'node_modules/electron');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  const signal = new AbortController().signal;
  const tracked = await trackedPaths(source, git(source, 'rev-parse', 'HEAD'), signal);
  const installation = { project, source, version: '1.0.0', entry: 'main.cjs', validate: async () => {} };
  for (const path of ['README.md', 'node_modules/electron/package.json', 'extra.js']) {
    const copy = await trialCopy(source, signal, true, { tracked, installation });
    try {
      await copy.verify!();
      writeFileSync(join(copy.target, path), 'substituted');
      await expect(copy.verify!()).rejects.toThrow(/副本.*变化/);
    } finally {
      await copy.release();
    }
  }
});
