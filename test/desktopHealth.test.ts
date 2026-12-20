import { afterEach, expect, it, vi } from 'vitest';
import { linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DesktopStore } from '../desktop/electron/desktopStore.js';
import { tempDir } from './helpers.js';

afterEach(() => vi.useRealTimers());

it('keeps only the last active phase and elapsed minutes when a desktop session stops unexpectedly', () => {
  vi.useFakeTimers();
  const dir = tempDir();
  const store = new DesktopStore(dir);
  store.running(2, 'thinking');
  vi.advanceTimersByTime(131_000);
  store.running(2, 'mixed');
  store.record('renderer', 2, 42);
  expect(store.problem).toMatchObject({ phase: 'mixed', uptimeMinutes: 2, active: 2, code: 42 });
  vi.advanceTimersByTime(180_000);
  store.running(1, 'reviewing');
  vi.advanceTimersByTime(12_000_000);
  const recovered = new DesktopStore(dir);
  expect(recovered.problem).toMatchObject({
    issue: 'unexpected', phase: 'reviewing', uptimeMinutes: 5, active: 1,
  });
  expect(recovered.diagnostics[0]).toMatchObject({ issue: 'renderer', phase: 'mixed', uptimeMinutes: 2 });
  recovered.close();
  expect(new DesktopStore(dir).problem).toBeUndefined();
});

it('drops arbitrary text and invalid numbers in both stored and live diagnostics', () => {
  const dir = tempDir();
  const path = join(dir, 'desktop-health.json');
  writeFileSync(path, JSON.stringify({
    open: true, active: 2, phase: 'private contents', uptimeMinutes: -5,
    events: [{ issue: 'memory', at: 12, active: 3, phase: 'private', uptimeMinutes: 'private', token: 'private' }],
  }));
  const store = new DesktopStore(dir);
  expect(store.problem).not.toHaveProperty('phase');
  expect(store.problem).not.toHaveProperty('uptimeMinutes');
  store.running(3, 'private' as never);
  store.record('private' as never, 3);
  store.record('utility', 3, Infinity);
  expect(JSON.stringify(store.diagnostics)).not.toContain('private');
  expect(readFileSync(path, 'utf8')).not.toContain('private');
  expect(store.problem).not.toHaveProperty('code');
});

it('never loads diagnostics or consent through links, and ignores oversized preference files', () => {
  const dir = tempDir();
  const external = join(tempDir(), 'other.json');
  const original = JSON.stringify({ open: true, active: 7, claudeQuotaConsent: true });
  writeFileSync(external, original);
  linkSync(external, join(dir, 'desktop-health.json'));
  linkSync(external, join(dir, 'desktop-settings.json'));
  const store = new DesktopStore(dir);
  expect(store.problem).toBeUndefined();
  expect(store.claude).toBe(false);
  expect(readFileSync(external, 'utf8')).toBe(original);
  const large = tempDir();
  writeFileSync(join(large, 'desktop-settings.json'), original + ' '.repeat(100_000));
  expect(new DesktopStore(large).claude).toBe(false);
});
