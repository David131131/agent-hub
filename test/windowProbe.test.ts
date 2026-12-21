import { EventEmitter } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { writeBridge } from '../desktop/electron/windowProbe/child.js';
import { tempDir } from './helpers.js';
import { afterEach, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { WindowProbe } from '../desktop/electron/windowProbe/index.js';
import { validStep } from '../desktop/electron/windowProbe/results.js';
import { collectLogs } from '../desktop/electron/runtime/process.js';
import type { RuntimeStatus } from '../desktop/src/shared/runtime.js';
import type { DesktopCase } from '../desktop/src/shared/desktopChecks.js';

const idle = new AbortController().signal;
const step: DesktopCase = { action: 'window' };
const exits: AbortController[] = [];
afterEach(() => {
  for (const controller of exits.splice(0)) controller.abort();
  vi.useRealTimers();
});

function fixture(bind = true) {
  const input = new PassThrough(),
    output = new PassThrough();
  const child = { pid: 4102, stdio: [null, null, null, input, output] } as unknown as ChildProcess;
  const status: RuntimeStatus = { phase: 'running', kind: 'electron', id: 'fixture', web: false, logs: [] };
  const owner = new AbortController();
  exits.push(owner);
  const mute = vi.fn(),
    guard = vi.fn();
  const calls: Array<{ id?: string; op: string; step?: DesktopCase }> = [];
  input.on('data', (b) => calls.push(JSON.parse(b.toString())));
  const probe = new WindowProbe(child, status, guard, owner.signal, mute);
  const reply = (fields: object = {}) => output.write(JSON.stringify({ pid: 4102, window: 14, ...fields }) + '\n');
  const respond = (extra: object) => reply({ id: calls.at(-1)?.id, ...extra });
  if (bind) reply({ state: 'ready' });
  return { probe, guard, status, calls, owner, reply, respond, input, output, mute };
}

it('gives no control when only the process is ready or no usable window appears', async () => {
  vi.useFakeTimers();
  const { probe, status, calls } = fixture(false);
  expect(status.window).toBe('waiting');
  await expect(probe.check(step, false, idle)).rejects.toThrow();
  vi.advanceTimersByTime(10001);
  expect(status.window).toBe('manual');
  expect(status.phase).toBe('running');
  expect(calls).toEqual([]);
});

it.each([{ pid: 0 }, { window: 0 }, { window: 15 }, { window: -2 }, { state: 'gone' }, { state: 'other' }])(
  'retires %j without killing the application',
  async (fields) => {
    const { probe, reply, status } = fixture();
    const pending = probe.check(step, false, idle);
    reply(fields);
    expect(status.phase).toBe('running');
    expect(probe.signal.aborted).toBe(true);
    await expect(pending).rejects.toThrow();
    await expect(probe.capture(idle)).rejects.toThrow();
  },
);

it('does not publish a late response when a subsequent call is in flight', async () => {
  const { probe, reply, calls, respond } = fixture();
  const request = new AbortController();
  const old = probe.check(step, false, request.signal);
  request.abort();
  await expect(old).rejects.toThrow();
  expect(calls[1].op).toBe('cancel');
  const current = probe.check(step, true, idle);
  reply({ id: calls[0].id, outcome: 'ok' });
  respond({ outcome: 'missing' });
  expect(await current).toMatchObject({ state: 'unsupported' });
});

it('a stale resume acknowledgement cannot unmute logs or unlock actions', async () => {
  const { probe, respond, calls, mute } = fixture();
  const resume = probe.takeover(false);
  respond({ ack: true });
  // Deliver another takeover before the resume continuation can run.
  const take = probe.takeover(true);
  respond({ ack: true });
  await expect(resume).rejects.toThrow();
  await take;
  expect(mute).not.toHaveBeenCalledWith(false);
  await expect(probe.capture(idle)).rejects.toThrow();
  await expect(probe.check(step, false, idle)).rejects.toThrow();
  expect(calls.map((x) => x.op)).toEqual(['takeover', 'takeover']);
  const resumeAgain = probe.takeover(false);
  respond({ ack: true });
  await resumeAgain;
  expect(mute).toHaveBeenLastCalledWith(false);
});

it('rapid takeover and resume discard the superseded transition and pause pending work', async () => {
  const { probe, reply, respond, calls, mute } = fixture();
  const pending = probe.check(step, false, idle);
  const handoff = probe.takeover(true);
  const firstId = calls.at(-1)!.id;
  const resume = probe.takeover(false);
  reply({ id: firstId, ack: true });
  await expect(pending).rejects.toThrow();
  await expect(handoff).rejects.toThrow();
  expect(mute).not.toHaveBeenCalledWith(false);
  await expect(probe.capture(idle)).rejects.toThrow();
  respond({ ack: true });
  await resume;
  expect(mute).toHaveBeenLastCalledWith(false);
});

it('checks the guard before dispatch and before accepting the response', async () => {
  const { probe, guard, calls, respond } = fixture();
  const req = probe.check(step, false, idle);
  guard.mockImplementation(() => {
    throw Error('revoked');
  });
  respond({ outcome: 'ok' });
  await expect(req).rejects.toThrow();
  await expect(probe.capture(idle)).rejects.toThrow();
  expect(calls).toHaveLength(1);
});

it('times out without resuming in a hung renderer', async () => {
  vi.useFakeTimers();
  const { probe, mute, status } = fixture();
  const pending = probe.takeover(false);
  vi.advanceTimersByTime(4501);
  await expect(pending).rejects.toThrow();
  expect(probe.signal.aborted).toBe(true);
  expect(status.window).toBe('manual');
  expect(mute).not.toHaveBeenCalledWith(false);
});

it('forwards only fixed checks, never renderer credentials or arbitrary text', async () => {
  const { probe, calls, respond } = fixture();
  const unsafe = { action: 'search', expected: 'result', value: 'RAW', selector: '#RAW' } as DesktopCase;
  const req = probe.check(unsafe, false, idle);
  expect(calls[0].step).toEqual({ action: 'search', expected: 'result' });
  respond({ outcome: 'private', details: 'RAW' });
  const report = await req;
  expect(report.state).toBe('manual');
  expect(JSON.stringify(report)).not.toContain('RAW');
  const unknown = probe.check(step, false, idle);
  respond({ outcome: 'RAW' });
  await expect(unknown).rejects.toThrow('有效');
});

it.each([
  { action: 'press' },
  { action: 'tab' },
  { action: 'expand', target: '\n' },
  { action: 'search' },
  { action: 'assert', expected: 'a'.repeat(81) },
  { action: 'window', target: 'x' },
  { action: 'window', expected: 'x' },
  { action: 'assert', expected: 'a\u200bb' },
])('rejects invalid action %j', (invalid) => {
  expect(validStep(invalid as DesktopCase)).toBe(false);
});

it('rejects malformed or excessive screenshot dimensions', async () => {
  const { probe, respond } = fixture();
  for (const png of [
    'not a png',
    Buffer.from(
      '89504e470d0a1a0a0000000d494844520000200000002000' + '00'.repeat(22) + '0000000049454e44ae426082',
      'hex',
    ).toString('base64'),
  ]) {
    const capture = probe.capture(idle);
    respond({ png });
    await expect(capture).rejects.toThrow('安全截图');
  }
});

it('drops partial lines across both edges of manual control on both streams', () => {
  const stdout = new PassThrough(),
    stderr = new PassThrough();
  const lines: string[] = [];
  const mute = collectLogs({ stdout, stderr } as unknown as ChildProcess, lines);
  stdout.write('ordinary\npartial');
  mute(true);
  stdout.write('private data\nsecret tail');
  stderr.write('private data\nsecret tail');
  mute(false);
  stderr.write('trailing\nvisible again\n');
  stdout.write('trailing\nvisible\n');
  expect(lines).toEqual(['ordinary', 'visible again', 'visible']);
});

it('aborting an in-flight check between command pipe destruction and close is safe', async () => {
  const { probe, input, status } = fixture();
  const ac = new AbortController();
  const check = probe.check(step, false, ac.signal);
  input.destroy();
  ac.abort();
  // The abort event is synchronous. Do not wait for close on the next tick.
  expect(probe.signal.aborted).toBe(true);
  expect(status.window).toBe('manual');
  await expect(check).rejects.toThrow();
  await expect(probe.takeover(true)).rejects.toThrow();
});
it('blocks the opt-in bridge during a simulated native dialog and restores the original API', async () => {
  const root = tempDir('hub-window-dialog-');
  try {
    const file = await writeBridge(root);
    const app = Object.assign(new EventEmitter(), { isReady: () => true });
    const no = () => false;
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: no,
      isCrashed: no,
      isDevToolsOpened: no,
      isLoadingMainFrame: no,
      getType: () => 'window',
      getURL: () => pathToFileURL(file).href,
    });
    const win = Object.assign(new EventEmitter(), {
      id: 1,
      webContents: contents,
      contentView: { children: [] },
      isVisible: () => true,
      isEnabled: () => true,
      getParentWindow: no,
      isDestroyed: no,
      isModal: no,
      isMinimized: no,
      isContentProtected: no,
    });
    let dismiss!: () => void;
    const promise = new Promise<void>((resolve) => {
      dismiss = resolve;
    });
    const showMessageBox = () => promise;
    const dialog = { showMessageBox };
    const ports: PassThrough[] = [];
    class Channel extends PassThrough {
      constructor() {
        super();
        ports.push(this);
      }
      unref() {}
    }
    const modules: Record<string, unknown> = {
      electron: { app, BrowserWindow: { getAllWindows: () => [win] }, dialog },
      'node:net': { Socket: Channel },
      'original-fs': { realpathSync: (s: string) => s, statSync: () => ({ isFile: () => true }) },
    };
    const load = createRequire(import.meta.url);
    let tick!: () => void;
    runInNewContext(readFileSync(file, 'utf8'), {
      process: { pid: 1, cwd: () => root },
      URL,
      Promise,
      setTimeout,
      clearInterval: () => {},
      setInterval: (fn: () => void) => {
        tick = fn;
        return { unref() {} };
      },
      require: (name: string) => modules[name] ?? load(name),
    });
    const states: string[] = [];
    ports[1].on('data', (buf) => states.push(JSON.parse(buf.toString()).state));
    tick();
    const answer = dialog.showMessageBox();
    expect(answer).toBe(promise);
    tick();
    dismiss();
    await answer;
    tick();
    expect(states).toEqual(['ready', 'manual', 'ready']);
    app.emit('will-quit');
    expect(dialog.showMessageBox).toBe(showMessageBox);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
