import { describe, expect, it, vi } from 'vitest';
import type { BrowserProbe, Observation } from '../desktop/electron/checks/contract.js';
import { CheckRun } from '../desktop/electron/checks/runner.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { randomUUID } from 'node:crypto';

const observation: Observation = {
  text: 'Example',
  title: 'Example',
  width: 900,
  height: 700,
  scrollWidth: 900,
  scrollHeight: 700,
  media: 0,
  clipped: 0,
  covered: 0,
  brokenImages: 0,
  lowContrast: 0,
  sensitive: false,
  controls: [],
};
function fake(overrides: Partial<BrowserProbe> = {}) {
  const life = new AbortController();
  const probe: BrowserProbe = {
    viewport: vi.fn(async () => {}),
    observe: vi.fn(async () => observation),
    capture: vi.fn(async () => new Uint8Array([7, 8])),
    perform: vi.fn(async () => {}),
    issues: () => [],
    signal: life.signal,
    takeover: vi.fn(async () => {}),
    dispose: vi.fn(async () => {
      life.abort();
    }),
    ...overrides,
  };
  return probe;
}
const consent = async () => true;
function task(vision = false) {
  return new CheckRun(
    { devices: ['desktop', 'phone'], schemes: ['dark', 'light'], interact: false, fullPage: true, vision },
    'fixture',
  );
}
describe('isolated browser check sessions', () => {
  it('does not inspect the page before approval or send a denied screenshot', async () => {
    const probe = fake(),
      review = vi.fn(),
      run = task(true);
    await run.run(probe, async () => false, review);
    expect(probe.observe).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(run.report.phase).toBe('stopped');
    expect(probe.signal.aborted).toBe(true);
  });
  it('keeps screenshot bytes out of status, reviews only the first frame, and counts no untested interaction as passed', async () => {
    const probe = fake(),
      review = vi.fn(async () => '["clear"]'),
      run = task(true);
    await run.run(probe, consent, review);
    expect(probe.capture).toHaveBeenCalledWith(true);
    expect(run.shots.size).toBe(4);
    expect(review).toHaveBeenCalledTimes(1);
    expect(run.report.steps.filter((s) => s.kind === 'model')).toHaveLength(1);
    expect(run.report.steps.filter((s) => s.kind === 'function')[0].state).toBe('skipped');
    expect(run.report.phase).toBe('incomplete');
    expect(JSON.stringify(run.report)).not.toContain('Example');
    expect(run.retain(new Uint8Array(8 * 1024 * 1024))).toBeUndefined();
    expect(probe.dispose).toHaveBeenCalledTimes(1);
  });
  it('never captures or reviews pages with sensitive fields', async () => {
    const probe = fake({ observe: async () => ({ ...observation, sensitive: true }) }),
      review = vi.fn(),
      run = task(true);
    await run.run(probe, consent, review);
    expect(probe.capture).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(run.shots.size).toBe(0);
    expect(run.report.phase).toBe('incomplete');
  });
  it('keeps local errors visible when no model is used and strips secrets', async () => {
    const probe = fake({ issues: () => [{ kind: 'console', detail: 'token=FICTITIOUS' }] }),
      review = vi.fn(),
      run = task();
    await run.run(probe, consent, review);
    expect(run.report.phase).toBe('failed');
    expect(review).not.toHaveBeenCalled();
    expect(JSON.stringify(run.report)).not.toContain('FICTITIOUS');
  });
  it('cancels a parked check when its view is closed', async () => {
    const life = new AbortController(),
      run = task();
    let start!: () => void, finish!: () => void;
    const started = new Promise<void>((r) => {
      start = r;
    });
    const probe = fake({
      signal: life.signal,
      viewport: async () => {
        start();
        await new Promise<void>((r) => {
          finish = r;
        });
      },
    });
    const done = run.run(probe, consent);
    await started;
    await run.control('takeover');
    finish();
    await new Promise((r) => setImmediate(r));
    expect(probe.capture).not.toHaveBeenCalled();
    expect(run.report.phase).toBe('manual');
    life.abort();
    await done;
    expect(run.report.phase).toBe('stopped');
    expect(probe.observe).not.toHaveBeenCalled();
  });
  it('does not allow selectors, scripts, remote targets, unbounded views or non-existent controls through IPC', () => {
    const input = {
      token: randomUUID(),
      dir: '/tmp/fixture',
      devices: ['desktop'],
      schemes: ['dark'],
      vision: false,
      interact: true,
    };
    expect(() => validateIpc('hub:startBrowserCheck', [input])).not.toThrow();
    for (const extra of [
      { url: 'https://example.invalid' },
      { selectors: [] },
      { script: 'alert()' },
      { devices: [] },
      { devices: ['phone', 'phone'] },
      { goal: 'x'.repeat(601) },
    ])
      expect(() => validateIpc('hub:startBrowserCheck', [{ ...input, ...extra }])).toThrow();
    expect(() => validateIpc('hub:controlBrowserCheck', [input.token, 'click'])).toThrow();
  });
});
