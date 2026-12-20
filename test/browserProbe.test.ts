import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { createBrowserProbe, watchIssues } from '../desktop/electron/checks/browser.js';
import { networkIssue, readIssues } from '../desktop/electron/checks/browser/issues.js';
import {
  localOrigin,
  viewportSize,
  validateAction,
  screenshotBounds,
} from '../desktop/electron/checks/browser/policy.js';
import type { BrowserAction } from '../desktop/electron/checks/contract.js';

it('binds custom origins by host and loopback services by port', () => {
  expect(localOrigin('hub-preview://one/index.html')).toBe('hub-preview://one');
  expect(localOrigin('hub-preview://two/index.html')).not.toBe(localOrigin('hub-preview://one/index.html'));
  expect(localOrigin('http://127.0.0.1:53219/entries?q=1')).toBe('http://127.0.0.1:53219');
  expect(localOrigin('http://127.0.0.1:53219/')).not.toBe(localOrigin('http://127.0.0.1:53220/'));
});
it.each([
  'file:///tmp/test',
  'data:text/html,ok',
  'about:blank',
  'https://example.invalid',
  'chrome://settings',
  'http://127.0.0.1.example.invalid:4555/',
  'http://127.0.0.1:4999@other.example/',
  'http://0.0.0.0:3080/',
  'http://localhost:4001/',
  'http://127.0.0.1:4321/.env',
  'http://127.0.0.1:4321/@fs/test',
  'hub-preview://name@host/path',
  'hub-preview:///path',
  'not a URL',
])('refuses %s as a local preview', (raw) => {
  expect(localOrigin(raw)).toBeUndefined();
});
it.each([
  { type: 'click', id: -1 },
  { type: 'fill', id: 2, value: 'a'.repeat(257) },
  { type: 'fill', id: 2, value: 'a\nb' },
  { type: 'scroll', y: Infinity },
  { type: 'drag', id: 123, to: 123 },
  { type: 'press', key: 'Enter' },
  { type: 'press', key: 'constructor' },
  { type: 'evaluate', code: 'text' },
  { type: 'open', url: 'file:///tmp' },
])('rejects unexpected actions %#', (action) => {
  expect(() => validateAction(action as BrowserAction)).toThrow();
});
it('uses bounded viewport and screenshot dimensions', () => {
  expect(viewportSize('phone', 'dark')).toEqual({ width: 390, height: 844 });
  expect(() => viewportSize('constructor' as never, 'dark')).toThrow();
  expect(() => viewportSize('desktop', 'none' as never)).toThrow();
  expect(() => screenshotBounds(1280, 800)).not.toThrow();
  for (const dims of [
    [0, 100],
    [-1, 1],
    [NaN, 3],
    [1, 8193],
    [3000, 3000],
  ])
    expect(() => screenshotBounds(dims[0], dims[1])).toThrow();
});
type WC = Parameters<typeof createBrowserProbe>[0];
function fakeContents(url = 'hub-preview://project/index.html', persistent = false) {
  const channel = new EventEmitter();
  const calls: string[] = [];
  let attached = false;
  const wc = Object.assign(new EventEmitter(), {
    getURL: () => url,
    isDestroyed: () => false,
    session: { isPersistent: () => persistent },
    debugger: Object.assign(channel, {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
        channel.emit('detach');
      },
      sendCommand: async (method: string) => {
        calls.push(method);
        return {};
      },
    }),
    executeJavaScriptInIsolatedWorld: async () => {},
  });
  return { wc: wc as unknown as WC, events: wc, calls };
}
it('never attaches to a persistent session, foreign address or existing debugger', () => {
  for (const { wc } of [fakeContents(undefined, true), fakeContents('https://example.invalid/')]) {
    expect(() => createBrowserProbe(wc)).toThrow();
    expect(wc.debugger.isAttached()).toBe(false);
  }
  const { wc } = fakeContents();
  wc.debugger.attach();
  expect(() => createBrowserProbe(wc)).toThrow();
  expect(wc.debugger.isAttached()).toBe(true);
});
it('denies a foreign navigation and aborts if the main frame changes origin', async () => {
  const { wc, events } = fakeContents();
  const probe = createBrowserProbe(wc);
  let prevented = 0;
  const event = { url: 'hub-preview://different/index.html', isMainFrame: true, preventDefault: () => prevented++ };
  events.emit('will-frame-navigate', event);
  expect(prevented).toBe(1);
  events.emit('did-start-navigation', event);
  expect(probe.signal.aborted).toBe(true);
  await probe.dispose();
  expect(wc.debugger.isAttached()).toBe(false);
  expect(events.listenerCount('before-input-event')).toBe(0);
  expect(events.listenerCount('before-mouse-event')).toBe(0);
  await expect(probe.observe()).rejects.toThrow();
});
it('records initial and live errors once with bounded, disposable redacted diagnostics', () => {
  const { wc, events } = fakeContents();
  watchIssues(wc);
  watchIssues(wc);
  expect(events.listenerCount('console-message')).toBe(1);
  const emit = (message: string, level = 'error') => events.emit('console-message', { message, level });
  emit('ignored', 'info');
  emit('first /Users/alice/example private_token=do-not-log');
  emit('first /Users/alice/example private_token=do-not-log');
  emit('https://127.0.0.1:5173/?credentials=test user@example.com');
  networkIssue(wc, 'Network.responseReceived', { response: { status: 503 } });
  networkIssue(wc, 'Network.loadingFailed', { canceled: true, errorText: 'ignored' });
  expect(readIssues(wc)).toHaveLength(3);
  expect(JSON.stringify(readIssues(wc))).not.toMatch(/alice|do-not-log|127\.0\.0\.1|credentials|example\.com|ignored/);
  const snapshot = readIssues(wc);
  snapshot[0].detail = 'mutated';
  expect(readIssues(wc)[0].detail).not.toBe('mutated');
  for (let i = 0; i < 90; i++) emit(String(i) + 'a'.repeat(500));
  expect(readIssues(wc)).toHaveLength(40);
  expect(readIssues(wc).every((i) => i.detail.length <= 220)).toBe(true);
  events.emit('destroyed');
  expect(readIssues(wc)).toEqual([]);
});
it('gives up the probe on debugger detach without touching a replacement owner', async () => {
  const { wc } = fakeContents();
  const probe = createBrowserProbe(wc);
  wc.debugger.detach();
  wc.debugger.attach();
  await probe.dispose();
  expect(probe.signal.aborted).toBe(true);
  expect(wc.debugger.isAttached()).toBe(true);
});
