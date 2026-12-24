import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { runNativeTurn, withNativeSlot, type NativeSlot } from '../src/core/workSessions/native/index.js';
import { MockAdapter, tempDir } from './helpers.js';

let root: string;
beforeEach(() => {
  root = realpathSync(tempDir('hub-group-'));
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
function slot(name: string, changes: Partial<NativeSlot> = {}): NativeSlot {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  return {
    projectKey: root,
    sessionId: name,
    requestId: 'request-' + name,
    member: 'codex',
    cwd,
    signal: new AbortController().signal,
    concurrency: 2,
    parallelWorkers: true,
    ...changes,
  };
}
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
function dispatch(s: NativeSlot, cli: MockAdapter) {
  const adapter = meteredAdapters(root, { [s.member]: cli })[s.member]!;
  return withNativeSlot(s, () =>
    runNativeTurn({
      member: s.member,
      requestId: s.requestId,
      adapter,
      prompt: s.requestId,
      options: {
        mode: 'worker',
        cwd: s.cwd,
        workerAccess: 'auto',
        resumeId: s.resumeId,
        signal: s.signal,
        usageTag: { kind: 'task', taskId: s.requestId },
      },
    }),
  );
}

it('runs two separately bound turns from one provider, cancels the queue before metering and drains in order', async () => {
  const busy = gate(),
    started: string[] = [],
    queued = vi.fn();
  const cli = new MockAdapter('codex', async (prompt) => {
    started.push(prompt);
    await busy.wait;
    return { text: prompt, sessionId: randomUUID() };
  });
  const a = dispatch(slot('a'), cli),
    b = dispatch(slot('b'), cli);
  const stop = new AbortController();
  const c = dispatch(slot('c', { signal: stop.signal, queued }), cli);
  const d = dispatch(slot('d'), cli);
  expect(started).toEqual(['request-a', 'request-b']);
  expect(queued).toHaveBeenCalledOnce();
  stop.abort();
  await expect(c).rejects.toMatchObject({ name: 'AbortError' });
  expect((await usageReport(root)).today).toBe(2);
  busy.open();
  expect((await Promise.all([a, b, d])).map((r) => r.text)).toEqual(['request-a', 'request-b', 'request-d']);
  expect(started).toEqual(['request-a', 'request-b', 'request-d']);
  expect((await usageReport(root)).today).toBe(3);
});

it('does not allow two callers to share a directory, session, request or native thread, even while waiting', async () => {
  const busy = gate(),
    id = randomUUID();
  const a = slot('a', { resumeId: id });
  const run = vi.fn(async () => {});
  const running = withNativeSlot(a, () => busy.wait);
  const link = join(root, 'alias');
  symlinkSync(a.cwd, link, 'junction');
  for (const changes of [
    { cwd: link },
    { cwd: mkdirSync(join(a.cwd, 'child'), { recursive: true })! },
    { sessionId: a.sessionId },
    { requestId: a.requestId },
    { resumeId: id.toUpperCase(), member: 'codex@QA' as const },
  ])
    await expect(withNativeSlot(slot('other', changes), run)).rejects.toThrow();
  const waiting = withNativeSlot(slot('queued', { concurrency: 1 }), async () => {});
  await expect(withNativeSlot(slot('queued'), run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  busy.open();
  await Promise.all([running, waiting]);
});

it('rechecks the checkout when a consultation clears without holding unrelated jobs or budget', async () => {
  const busy = gate(),
    queued = vi.fn();
  const consulting = withConsultationSlot(
    root,
    'codex@咨询',
    new AbortController().signal,
    () => {},
    () => busy.wait,
  );
  const cli = new MockAdapter('codex', () => ({}));
  const a = slot('a', { concurrency: 1, queued });
  const waiting = dispatch(a, cli);
  expect(queued).toHaveBeenCalledOnce();
  await withNativeSlot(slot('b', { member: 'claude', concurrency: 1 }), async () => {});
  renameSync(a.cwd, a.cwd + '.old');
  mkdirSync(a.cwd);
  busy.open();
  await consulting;
  await expect(waiting).rejects.toThrow(/目录/);
  expect(cli.calls).toHaveLength(0);
  expect((await usageReport(root)).today).toBe(0);
});

it('serializes named aliases when parallel workers are off, preserving independent providers', async () => {
  const busy = gate(),
    order: string[] = [];
  const run = (s: NativeSlot) =>
    withNativeSlot(s, async () => {
      order.push(s.sessionId);
      if (s.sessionId === 'a') await busy.wait;
    });
  const a = run(slot('a', { member: 'codex@one', parallelWorkers: false }));
  const b = run(slot('b', { member: 'codex@two', parallelWorkers: false }));
  const c = run(slot('c', { member: 'claude@one', parallelWorkers: false }));
  expect(order).toEqual(['a', 'c']);
  busy.open();
  await Promise.all([a, b, c]);
  expect(order).toEqual(['a', 'c', 'b']);
});

it('honors a final daily reservation shared by concurrent turns', async () => {
  saveUsageSettings(root, { dailyLimit: 1, mode: 'balanced' });
  const cli = new MockAdapter('codex', () => ({ text: 'one' }));
  const results = await Promise.allSettled([dispatch(slot('a'), cli), dispatch(slot('b'), cli)]);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/预算/);
  expect(cli.calls).toHaveLength(1);
  expect((await usageReport(root)).today).toBe(1);
});
