import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withHubCapacity } from '../src/core/workSessions/native/scheduler.js';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import type { AgentRunOptions } from '../src/core/types.js';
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
function invoke(s: NativeSlot, cli: MockAdapter, onOutput?: AgentRunOptions['onOutput']) {
  const adapter = meteredAdapters(root, { [s.member]: cli })[s.member]!;
  return runNativeTurn({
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
      onOutput,
    },
  });
}
it('shares a project limit with authorized Hub turns without giving native CLIs a Hub slot', async () => {
  const hold = gate(),
    ready = gate(),
    queued = gate();
  const first = withNativeSlot(slot('native', { concurrency: 1 }), () => {
    ready.open();
    return hold.wait;
  });
  await ready.wait;
  let called = false;
  const second = withHubCapacity(slot('hub', { member: 'ollama', concurrency: 1, queued: queued.open }), async () => {
    called = true;
  });
  try {
    await queued.wait;
    expect(called).toBe(false);
  } finally {
    hold.open();
  }
  await Promise.all([first, second]);
  expect(called).toBe(true);
  await expect(withHubCapacity(slot('invalid'), async () => {})).rejects.toThrow();
});
function dispatch(s: NativeSlot, cli: MockAdapter) {
  return withNativeSlot(s, () => invoke(s, cli));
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

it('rejects inherited threads on handoff, requires a fresh receipt, then resumes only the recipient thread', async () => {
  const sourceId = randomUUID(),
    ownId = randomUUID();
  const source = slot('source'),
    next = slot('recipient', { handoff: true });
  const cli = new MockAdapter('codex', () => ({ sessionId: sourceId, text: 'source-only' }));
  await dispatch(source, cli);
  await expect(dispatch({ ...next, resumeId: sourceId }, cli)).rejects.toThrow(/交接/);
  await expect(dispatch({ ...next, handoff: false, resumeId: sourceId }, cli)).rejects.toThrow(/线程/);
  expect(cli.calls).toHaveLength(1);
  await expect(dispatch(next, cli)).rejects.toThrow(/线程/);
  expect(cli.calls[1].opts.resumeId).toBeUndefined();
  const recipient = new MockAdapter('codex', () => ({ sessionId: ownId }));
  expect(await dispatch(next, recipient)).toMatchObject({ continuity: 'new', sessionId: ownId });
  const follow = { ...next, requestId: 'follow', handoff: false, resumeId: ownId };
  expect(await dispatch(follow, recipient)).toMatchObject({ continuity: 'verified', sessionId: ownId });
  await expect(dispatch({ ...follow, member: 'codex@other' }, recipient)).rejects.toThrow(/线程/);
  await expect(dispatch({ ...follow, cwd: slot('elsewhere').cwd }, recipient)).rejects.toThrow(/线程/);
  expect(recipient.calls).toHaveLength(2);
  await expect(dispatch({ ...follow, requestId: 'fresh', resumeId: undefined }, recipient)).rejects.toThrow(
    /旧原生线程/,
  );
});

it('refuses a duplicate concurrent first receipt, including named aliases', async () => {
  const id = randomUUID(),
    a = slot('a'),
    b = slot('b', { member: 'codex@second' });
  const cli = () => ({ text: 'first receipt', sessionId: id });
  const results = await Promise.allSettled([
    dispatch(a, new MockAdapter(a.member, cli)),
    dispatch(b, new MockAdapter(b.member, cli)),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  expect(String(refused.reason)).toMatch(/线程/);
  expect(String(refused.reason)).not.toContain(id);
});

it('rejects changes in the actual adapter call and a second dispatch from a single grant', async () => {
  const owned = slot('request', { handoff: true }),
    cli = new MockAdapter('codex', () => ({ text: 'only once' }));
  await withNativeSlot(owned, async () => {
    for (const change of [
      { signal: new AbortController().signal },
      { requestId: 'unrelated' },
      { resumeId: randomUUID() },
      { cwd: slot('unrelated').cwd },
    ]) {
      await expect(invoke({ ...owned, ...change }, cli)).rejects.toThrow(/派发/);
    }
    await invoke(owned, cli);
    await expect(invoke(owned, cli)).rejects.toThrow(/派发/);
  });
  expect(cli.calls).toHaveLength(1);
  expect((await usageReport(root)).today).toBe(1);
});

it('waits for the cancelled adapter to exit and drops both late tool events and its reply', async () => {
  const stop = new AbortController(),
    drained = gate();
  const a = slot('a', { signal: stop.signal, concurrency: 1 }),
    b = slot('b', { concurrency: 1 });
  const first = vi.fn(),
    second = vi.fn();
  const cli = new MockAdapter('codex', async (prompt, opts) => {
    opts.onOutput?.('stdout', 'stdout', 'command');
    if (prompt === a.requestId) await drained.wait;
    return { text: prompt, sessionId: randomUUID() };
  });
  const running = withNativeSlot(a, () => invoke(a, cli, first));
  stop.abort();
  const waiting = withNativeSlot(b, () => invoke(b, cli, second));
  await Promise.resolve();
  expect(cli.calls).toHaveLength(1);
  cli.calls[0].opts.onOutput?.('late', 'stdout', 'command');
  drained.open();
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  await expect(waiting).resolves.toMatchObject({ ok: true, text: b.requestId });
  cli.calls[1].opts.onOutput?.('late', 'stdout', 'command');
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  const { records } = await usageReport(root);
  expect(records.map((r) => [r.taskId, r.result]).sort()).toEqual([
    [a.requestId, 'cancelled'],
    [b.requestId, 'ok'],
  ]);
});

it('reserves the provider for revalidation, releases on failure, and does not block another project', async () => {
  const checking = gate(),
    during = vi.fn(async () => {}),
    queued = vi.fn();
  const a = slot('a', { concurrency: 1 });
  const bad = withNativeSlot(a, async () => {
    await checking.wait;
    throw Error('stale');
  });
  const consult = withConsultationSlot(root, 'codex@one', new AbortController().signal, queued, during);
  expect(queued).toHaveBeenCalledOnce();
  const other = vi.fn(async () => {});
  await withNativeSlot(slot('independent', { projectKey: 'other', concurrency: 1 }), other);
  expect(other).toHaveBeenCalledOnce();
  expect(during).not.toHaveBeenCalled();
  checking.open();
  await expect(bad).rejects.toThrow('stale');
  await consult;
  expect(during).toHaveBeenCalledOnce();
  await withNativeSlot(a, other);
  expect(other).toHaveBeenCalledTimes(2);
});

it('rejects an invalid cap and releases aborted or failed queue callbacks without allocating capacity', async () => {
  const pending = gate(),
    run = vi.fn(async () => {}),
    a = slot('a', { concurrency: 1 }),
    b = slot('b', { concurrency: 1 });
  for (const concurrency of [0, 1.5, 9, NaN])
    await expect(withNativeSlot({ ...b, concurrency }, run)).rejects.toThrow(/并发/);
  const busy = withNativeSlot(a, () => pending.wait);
  const stop = new AbortController();
  await expect(withNativeSlot({ ...b, signal: stop.signal, queued: () => stop.abort() }, run)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await expect(
    withNativeSlot(
      {
        ...b,
        queued: () => {
          throw Error('closed');
        },
      },
      run,
    ),
  ).rejects.toThrow('closed');
  expect(run).not.toHaveBeenCalled();
  pending.open();
  await busy;
  await withNativeSlot(b, run);
  expect(run).toHaveBeenCalledOnce();
});

it('updates the queue reason when a consultation ends but project capacity is still taken', async () => {
  const busy = gate(),
    active = gate(),
    queued = vi.fn(),
    run = vi.fn(async () => {});
  const consult = withConsultationSlot(
    root,
    'codex',
    new AbortController().signal,
    () => {},
    () => busy.wait,
  );
  const waiting = withNativeSlot(slot('a', { concurrency: 1, queued }), run);
  const running = withNativeSlot(slot('b', { member: 'claude', concurrency: 1 }), () => active.wait);
  try {
    expect(queued).toHaveBeenLastCalledWith(expect.stringContaining('咨询'));
    busy.open();
    await consult;
    expect(queued).toHaveBeenLastCalledWith(expect.stringContaining('并发'));
    expect(run).not.toHaveBeenCalled();
  } finally {
    busy.open();
    active.open();
    await Promise.all([running, waiting, consult]);
  }
  expect(run).toHaveBeenCalledOnce();
});
