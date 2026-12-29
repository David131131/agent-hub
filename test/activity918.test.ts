import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { realpathSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, it, vi, expect } from 'vitest';
import { ProjectTerminals } from '../desktop/electron/development/terminal.js';
import { PageDebugger } from '../desktop/electron/development/debugger.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { tempDir } from './helpers.js';
import { progressBatch } from '../desktop/src/components/workSessions/progressBatch.js';
import { observeScene } from '../desktop/src/components/pixel/sceneClock.js';
import { setWorkspaceMode } from '../desktop/src/workspaceMode.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reduces ambient progress paints while preserving team switches, final state and cleanup', () => {
  const paint = vi.fn();
  const batch = progressBatch(paint, () => 'auto');
  const sample = { id: 'a', requestId: 'a1', title: 'first', member: 'claude' as const, message: '' };
  batch.next('folder', sample);
  for (let i = 0; i < 120; i++) batch.next('folder', { ...sample, message: String(i) });
  expect(paint).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  expect(paint).toHaveBeenLastCalledWith('folder', { ...sample, message: '119' });
  batch.next('folder', { ...sample, message: 'stale' });
  const duo = { ...sample, others: [{ ...sample, id: 'b', requestId: 'b1' }] };
  batch.next('folder', duo);
  expect(paint).toHaveBeenLastCalledWith('folder', duo);
  batch.next('folder', { ...duo, message: 'stale' });
  batch.next('folder');
  vi.advanceTimersByTime(500);
  expect(paint).toHaveBeenCalledTimes(4);
  expect(paint).toHaveBeenLastCalledWith('folder', undefined);
  batch.next('folder', sample);
  batch.next('folder', { ...sample, message: 'late' });
  batch.dispose();
  vi.advanceTimersByTime(500);
  expect(paint).toHaveBeenCalledTimes(5);
});

it('drives only visible idle avatars with one shared timer, including hide, mode changes and unmount', () => {
  const doc = Object.assign(new EventTarget(), { hidden: false, documentElement: { dataset: {} } });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', doc);
  let visit!: (rows: unknown[]) => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: typeof visit) {
        visit = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const elements = Array.from(
    { length: 120 },
    () => ({ dataset: {}, toggleAttribute: vi.fn(), removeAttribute: vi.fn() }) as unknown as HTMLElement,
  );
  const dispose = elements.map((el) => observeScene(el, true));
  expect(vi.getTimerCount()).toBe(0);
  visit(elements.slice(0, 2).map((target) => ({ target, isIntersecting: true, intersectionRatio: 1 })));
  expect(vi.getTimerCount()).toBe(1);
  const initial = elements[0]!.dataset.bob;
  vi.advanceTimersByTime(650);
  expect(elements[0]!.dataset.bob).not.toBe(initial);
  expect(elements[1]!.dataset.bob).toBe(elements[0]!.dataset.bob);
  expect(elements[2]!.dataset.bob).toBeUndefined();
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(1);
  setWorkspaceMode('economy');
  expect(vi.getTimerCount()).toBe(0);
  setWorkspaceMode('auto');
  expect(vi.getTimerCount()).toBe(1);
  dispose.forEach((close) => close());
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps visible task clocks live but switches sprite motion immediately with the system preference', () => {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('matchMedia', () => media);
  const element = { dataset: {}, toggleAttribute: vi.fn(), removeAttribute: vi.fn() } as unknown as HTMLElement;
  const update = vi.fn();
  const dispose = observeScene(element, true, update);
  try {
    expect(update).toHaveBeenLastCalledWith(true, true);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(update).toHaveBeenLastCalledWith(true, false);
    expect(vi.getTimerCount()).toBe(0);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    expect(update).toHaveBeenLastCalledWith(false, false);
    expect(vi.getTimerCount()).toBe(0);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenLastCalledWith(true, true);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    dispose();
  }
  update.mockClear();
  media.dispatchEvent(new Event('change'));
  expect(update).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps order and backpressure, flushes the terminal tail before exit and ignores late data', async () => {
  const dir = realpathSync(tempDir());
  try {
    const output = vi.fn();
    let data!: (chunk: string) => void, exit!: (e: { exitCode: number }) => void;
    const pty = {
      pid: -1,
      onData: (cb: typeof data) => {
        data = cb;
        return { dispose() {} };
      },
      onExit: (cb: typeof exit) => {
        exit = cb;
        return { dispose() {} };
      },
      kill: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    const shell = new ProjectTerminals(
      { root: () => dir, confirm: async () => true, focused: () => true, emit: output },
      () => pty,
    );
    const scope = { dir, projectKey: projectKey(dir), id: randomUUID() };
    expect(await shell.handle({ ...scope, type: 'open', cols: 80, rows: 20 })).toBe(true);
    for (let i = 0; i < 200; i++) data('a');
    expect(output).not.toHaveBeenCalled();
    expect(await shell.handle({ ...scope, type: 'ack', count: 200 })).toBe(false);
    vi.advanceTimersByTime(10);
    expect(output).toHaveBeenCalledTimes(1);
    expect(output.mock.calls[0]![0].data).toBe('a'.repeat(200));
    data('x'.repeat(131072));
    expect(pty.pause).toHaveBeenCalledOnce();
    expect(await shell.handle({ ...scope, type: 'ack', count: 131072 })).toBe(true);
    expect(pty.resume).toHaveBeenCalledOnce();
    data('终');
    data('端');
    exit({ exitCode: 0 });
    data('ignored');
    vi.advanceTimersByTime(20);
    expect(output.mock.calls.slice(-2).map((c) => c[0])).toEqual([
      { id: scope.id, type: 'data', data: '终端' },
      { id: scope.id, type: 'exit', code: 0 },
    ]);
    expect(output).toHaveBeenCalledTimes(4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('releases all terminals even if the renderer disappears before a buffered write or during exit', async () => {
  const dir = realpathSync(tempDir());
  try {
    const kill = vi.fn();
    const emit = vi.fn(() => {
      throw new Error('Object has been destroyed');
    });
    const feeds: Array<(data: string) => void> = [];
    const shell = new ProjectTerminals(
      { root: () => dir, confirm: async () => true, focused: () => true, emit },
      () => ({
        pid: -1,
        onData: (cb) => {
          feeds.push(cb);
          return { dispose() {} };
        },
        onExit: () => ({ dispose() {} }),
        kill,
        write() {},
        resize() {},
        pause() {},
        resume() {},
      }),
    );
    for (let i = 0; i < 3; i++) {
      expect(
        await shell.handle({ dir, projectKey: projectKey(dir), id: randomUUID(), type: 'open', cols: 80, rows: 20 }),
      ).toBe(true);
    }
    feeds[0]!('in flight');
    vi.advanceTimersByTime(12);
    expect(kill).toHaveBeenCalledTimes(1);
    feeds[1]!('pending');
    shell.close();
    expect(shell.busy).toBe(false);
    for (const feed of feeds) feed('ignored');
    shell.close();
    vi.advanceTimersByTime(50);
    expect(kill).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledTimes(5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('bounds console update frequency and signals breakpoints without forwarding raw page data', async () => {
  const changed = vi.fn();
  let attached = false;
  const debug = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    detach: () => {
      attached = false;
    },
    sendCommand: async () => ({}),
  });
  const bridge = new PageDebugger(
    { debugger: debug, isDestroyed: () => false } as never,
    'http://127.0.0.1:7700',
    '',
    'key',
    changed,
  );
  await bridge.start(false);
  const log = () =>
    debug.emit('message', null, 'Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'progress' }] });
  for (let i = 0; i < 500; i++) log();
  vi.advanceTimersByTime(80);
  expect(changed.mock.calls).toEqual([[]]);
  expect((await bridge.handle({ type: 'read' }))?.messages[0]?.count).toBe(500);
  debug.emit('message', null, 'Debugger.paused', { reason: 'other', callFrames: [] });
  expect(changed).toHaveBeenCalledTimes(2);
  debug.emit('message', null, 'Debugger.resumed', {});
  expect(changed).toHaveBeenCalledTimes(3);
  log();
  bridge.close();
  const count = changed.mock.calls.length;
  vi.advanceTimersByTime(150);
  log();
  vi.advanceTimersByTime(150);
  expect(changed).toHaveBeenCalledTimes(count);
  expect(debug.listenerCount('message')).toBe(0);
});
