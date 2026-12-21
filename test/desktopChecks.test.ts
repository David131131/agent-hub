import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesktopRun } from '../desktop/electron/desktopChecks/runner.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { desktopPlan } from '../desktop/electron/desktopChecks/schema.js';
import type { DesktopResult } from '../desktop/electron/desktopChecks/contract.js';
import type { DesktopCase } from '../desktop/src/shared/desktopChecks.js';

const windowStep = { action: 'window' } as const;
const tab = { action: 'tab', target: '账单', expected: '已切换' } as const;
const runtimeId = '228ee9d9-035b-4515-ae37-132a1b2832ca';
const passed: DesktopResult = { state: 'passed', actual: '已核对' };
const approve = async () => true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(steps: DesktopCase[] = [windowStep], capture = false) {
  const lost = new AbortController();
  const probe = {
    signal: lost.signal,
    takeover: vi.fn(async (_manual: boolean) => {}),
    check: vi.fn(
      async (_step: DesktopCase, _verifyOnly: boolean, _signal: AbortSignal): Promise<DesktopResult> => passed,
    ),
    capture: vi.fn(async (_signal: AbortSignal): Promise<Uint8Array> => new Uint8Array()),
  };
  const validate = vi.fn(async () => {});
  const run = new DesktopRun(
    { dir: '/tmp/fixture', runtimeId, steps, capture },
    { probe, signal: lost.signal, validate },
  );
  return { run, probe, lost, validate };
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it.each(
  [
    [],
    [tab],
    [windowStep, windowStep],
    [windowStep, { action: 'click', selector: '#save' }],
    [windowStep, { action: 'tab', target: '账单\n确认' }],
    [windowStep, { action: 'scroll', target: 'window' }],
    [windowStep, { action: 'assert' }],
    [windowStep, { action: 'expand', target: 'A'.repeat(49) }],
    [windowStep, { action: 'search', value: 'secret', expected: '检索结果' }],
    [windowStep, { action: 'assert', expected: '\u202e OK' }],
    [windowStep, ...Array(8).fill(tab)],
  ].map((steps) => ({ steps })),
)('rejects invalid/replayable instructions %#', ({ steps }) => {
  expect(desktopPlan.safeParse(steps).success).toBe(false);
});

it('validates each privileged IPC argument before it enters the controller', () => {
  const request = { dir: '/a', runtimeId, steps: [windowStep, tab], capture: false };
  expect(() => validateIpc('hub:startDesktopCheck', [request])).not.toThrow();
  for (const patch of [{ url: 'file:///x' }, { pid: 23 }, { capture: 1 }, { token: runtimeId }, { runtimeId: 'bad' }])
    expect(() => validateIpc('hub:startDesktopCheck', [{ ...request, ...patch }])).toThrow();
  expect(() => validateIpc('hub:desktopCheckPlan', [{ dir: '/a' }, [{ ...windowStep, shot: runtimeId }]])).toThrow();
  expect(() =>
    validateIpc('hub:startRuntime', [{ dir: '/a', kind: 'vite', fingerprint: 'a', desktop: true }]),
  ).toThrow();
  expect(() => validateIpc('hub:controlDesktopCheck', [runtimeId, 'replay'])).toThrow();
});

it.each(['stop', 'close', 'decline'] as const)('does not start after a late answer or denial (%s)', async (how) => {
  const { run, probe, lost } = fixture();
  const decision = deferred<boolean>();
  const job = run.start(() => decision.promise);
  await vi.advanceTimersByTimeAsync(0);
  if (how === 'close') lost.abort();
  if (how === 'stop') await run.stop();
  decision.resolve(how !== 'decline');
  await job;
  await vi.advanceTimersByTimeAsync(5000);
  expect(run.report.phase).toBe('stopped');
  expect(probe.check).not.toHaveBeenCalled();
  expect(probe.takeover).not.toHaveBeenCalled();
});

it('rechecks the binding after confirmation and before each step', async () => {
  const { run, validate, probe } = fixture([windowStep, tab]);
  await run.start(approve);
  await vi.advanceTimersByTimeAsync(500);
  validate.mockRejectedValueOnce(Error('different project'));
  await vi.advanceTimersByTimeAsync(500);
  expect(run.report.phase).toBe('incomplete');
  expect(probe.check).toHaveBeenCalledTimes(1);
});

it('pause then takeover is effective even before the first scheduled action', async () => {
  const { run, probe } = fixture();
  await run.start(approve);
  await run.control('pause');
  await run.control('takeover');
  expect(run.report.phase).toBe('manual');
  await vi.advanceTimersByTimeAsync(18000);
  expect(probe.check).not.toHaveBeenCalled();
  await run.control('resume');
  await vi.advanceTimersByTimeAsync(500);
  expect(probe.check.mock.calls[0][1]).toBe(false);
  expect(run.report.phase).toBe('passed');
});

it('does not repeat a click after a takeover during the operation', async () => {
  const { run, probe } = fixture([windowStep, tab]);
  const delayed = deferred<DesktopResult>();
  probe.check.mockResolvedValueOnce(passed).mockImplementationOnce(() => delayed.promise);
  await run.start(approve);
  await vi.advanceTimersByTimeAsync(800);
  await run.control('takeover');
  expect(probe.check.mock.calls[1][2].aborted).toBe(true);
  await run.control('resume');
  delayed.resolve({ state: 'failed', actual: '过期结果' });
  await vi.advanceTimersByTimeAsync(600);
  expect(run.report.phase).toBe('passed');
  expect(probe.check.mock.calls.map(([step, verify]) => [step.action, verify])).toEqual([
    ['window', false],
    ['tab', false],
    ['tab', true],
  ]);
});

it('does not capture a sensitive screen or record information while manual', async () => {
  const { run, probe } = fixture([windowStep], true);
  probe.check.mockResolvedValueOnce({ state: 'manual', actual: '需手动登录' });
  await run.start(approve);
  await vi.advanceTimersByTimeAsync(60000);
  expect(run.report.phase).toBe('manual');
  expect(probe.check).toHaveBeenCalledTimes(1);
  expect(probe.capture).not.toHaveBeenCalled();
  await run.control('resume');
  await vi.advanceTimersByTimeAsync(1000);
  expect(run.report.phase).toBe('passed');
  expect(probe.capture).toHaveBeenCalledTimes(1);
  expect(run.shots.size).toBe(0);
});

it('holds stop until the child acknowledges the end of in-flight work', async () => {
  const { run, probe } = fixture();
  const ack = deferred<void>();
  await run.start(approve);
  probe.takeover.mockImplementationOnce(() => ack.promise);
  const stopping = run.control('stop');
  await vi.advanceTimersByTimeAsync(1000);
  expect(run.active).toBe(true);
  expect(run.report.phase).not.toBe('stopped');
  expect(probe.check).not.toHaveBeenCalled();
  ack.resolve();
  await stopping;
  expect(run.report.phase).toBe('stopped');
});

it('rejects late screenshots after stopping and never reports success on a broken handoff', async () => {
  const { run, probe } = fixture([windowStep], true);
  const image = deferred<Uint8Array>();
  probe.capture.mockImplementationOnce(() => image.promise);
  await run.start(approve);
  await vi.advanceTimersByTimeAsync(500);
  probe.takeover.mockRejectedValueOnce(Error('pipe closed'));
  await run.control('stop');
  expect(run.report.phase).toBe('incomplete');
  image.resolve(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  await vi.advanceTimersByTimeAsync(500);
  expect(run.shots.size).toBe(0);
});

it('records failure, suppresses subsequent actions and masks tokens', async () => {
  const { run, probe } = fixture([windowStep, tab]);
  probe.check.mockResolvedValueOnce({ state: 'failed', actual: 'token=private-value' });
  await run.start(approve);
  await vi.advanceTimersByTimeAsync(2000);
  expect(run.report.phase).toBe('failed');
  expect(run.report.steps.map((s) => s.state)).toEqual(['failed', 'skipped']);
  expect(JSON.stringify(run.report)).not.toContain('private-value');
  expect(probe.capture).not.toHaveBeenCalled();
});
