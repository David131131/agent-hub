import { afterEach, expect, it, vi } from 'vitest';
import { createOpeningInput } from '../desktop/src/components/openingInput.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function prepare() {
  const field = { value: 'same draft', selectionStart: 2, selectionEnd: 4, selectionDirection: 'backward' };
  const body = {};
  const page = { activeElement: field as object, body, hasFocus: () => true };
  vi.stubGlobal('document', page);
  const target = { value: field.value, getClientRects: () => [1], closest: () => null, focus: vi.fn(), setSelectionRange: vi.fn() };
  const bridge = createOpeningInput();
  function leave() {
    bridge.leave('project', 'chat', field as HTMLTextAreaElement);
    page.activeElement = body;
  }
  const enter = (key = 'project', cid = 'chat') => bridge.enter(key, cid, target as unknown as HTMLTextAreaElement);
  return { page, target, bridge, enter, leave };
}

it('only moves the selection during the matching startup render', async () => {
  const { target, leave, enter } = prepare();
  leave();
  enter();
  enter();
  expect(target.setSelectionRange).toHaveBeenCalledWith(2, 4, 'backward');
  await Promise.resolve();
  expect(target.focus).toHaveBeenCalledOnce();
  const next = prepare();
  next.leave();
  await Promise.resolve();
  next.enter();
  expect(next.target.focus).not.toHaveBeenCalled();
});

it('does not override focus changes, another project, another conversation or changed text', () => {
  for (const change of ['focus', 'project', 'chat', 'text', 'background']) {
    const { page, target, leave, enter } = prepare();
    leave();
    if (change === 'focus') page.activeElement = {};
    if (change === 'text') target.value += '...';
    if (change === 'background') page.hasFocus = () => false;
    enter(change === 'project' ? 'other' : 'project', change === 'chat' ? 'other' : 'chat');
    enter();
    expect(target.focus).not.toHaveBeenCalled();
  }
});

it('keeps the startup field through consecutive compositions and releases on blur or removal', async () => {
  vi.useFakeTimers();
  const { bridge, leave } = prepare();
  bridge.begin();
  const first = bridge.pending;
  expect(first).toBeDefined();
  bridge.end();
  bridge.begin();
  await vi.runAllTimersAsync();
  expect(bridge.pending).toBe(first);
  bridge.end();
  await vi.runAllTimersAsync();
  await first;
  expect(bridge.pending).toBeUndefined();
  bridge.begin();
  const second = bridge.pending;
  leave();
  await second;
  expect(bridge.pending).toBeUndefined();
});
