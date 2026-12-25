import { saveTeam } from '../src/core/config.js';
import { verifyEngine } from '../src/core/engine/verification.js';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import { steeringListener } from '../src/core/workSessions/native/codex.js';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';
import type { CoordinationGrant, TaskGrant } from '../desktop/src/shared/coordination.js';

let home: string, dir: string, projects: ProjectSessions, center: WorkCenter, codex: MockAdapter;
let handler: ConstructorParameters<typeof MockAdapter>[1], grant: CoordinationGrant;
const list = () => center.command(dir, { type: 'list' });
const confirm = vi.fn(async () => true);
const hooks = { validate: vi.fn(async () => {}), claim: vi.fn(() => {}) };
const open = async () => {
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex } }),
    async () => true,
  );
  await projects.open(dir);
  center = new WorkCenter(projects, confirm);
};
const status = () => center.coordinationStatus(dir, grant.id);
const start = (draft = false) => center.startCoordination(dir, grant, hooks, draft);
const finish = async () => {
  await vi.waitFor(() => expect(center.isCoordinating(dir)).toBe(false), { interval: 40, timeout: 40000 });
  expect(projects.hasWorkSession(dir)).toBe(false);
  return status();
};
const task = (id: string): TaskGrant => ({
  taskId: id,
  title: '任务 ' + id,
  member: 'codex',
  fingerprint: list().members.find((m) => m.id === 'codex')!.fingerprint,
  label: 'Codex',
  prompt: 'work ' + id,
  reason: '测试',
});
beforeEach(async () => {
  vi.clearAllMocks();
  home = tempDir();
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false, concurrency: 2, parallelWorkers: true }),
  );
  handler = (p, { cwd, resumeId }) => {
    writeFileSync(join(cwd, p.slice(-1) + '.txt'), p.slice(-6));
    return { text: 'ok', sessionId: resumeId ?? randomUUID(), tokens: 7 };
  };
  codex = new MockAdapter('codex', (p, o) => handler(p, o), { version: 'codex-cli 0.179.0' });
  await open();
  grant = {
    id: randomUUID(),
    projectKey: list().projectKey,
    revision: '1'.repeat(64),
    conversationId: projects.states[0].conversationId,
    messageId: randomUUID(),
    base: git(dir, 'rev-parse', 'HEAD'),
    ref: 'refs/heads/main',
    goal: '目标',
    tasks: [task('A')],
    afterFirst: false,
    combine: false,
    minutes: 10,
    expiresAt: Date.now() + 600000,
    callLimit: 1,
  };
});
afterEach(async () => {
  projects.stopAll();
  if (center.isCoordinating(dir)) {
    await center.stopCoordination(dir, grant.id);
    await finish();
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const p of [dir, home]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});

it('reserves once, appends drafts without executing and refuses replay across restart', async () => {
  const s = center.command(dir, {
    type: 'create',
    projectKey: grant.projectKey,
    member: 'codex',
    fingerprint: grant.tasks[0].fingerprint,
  }).sessions[0];
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: s.id, text: '先保留' });
  grant.tasks[0].sessionId = s.id;
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  expect(await start(true)).toMatchObject({ phase: 'draft', calls: 0 });
  expect(list().sessions.find((t) => t.id === s.id)!.draft).toBe('先保留\n\nwork A');
  expect(list().sessions[0].rounds).toEqual([]);
  await open();
  expect((await status()).phase).toBe('draft');
  grant.conversationId = projects.states[0].conversationId;
  await expect(start()).rejects.toThrow(/已登记/);
  expect(hooks.claim).toHaveBeenCalledTimes(1);
  expect(codex.calls).toHaveLength(0);
  expect(confirm).not.toHaveBeenCalled();
});

it('binds the exact session, retains an unrelated draft and resumes the authorized candidate with no extra prompt', async () => {
  await start();
  const first = await finish();
  expect(first, first.message).toMatchObject({
    phase: 'completed',
    calls: 1,
    tasks: [{ phase: 'pending', round: { calls: 1, tokens: 7 } }],
  });
  const { sessionId, round } = first.tasks[0];
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: sessionId!, text: '我的草稿' });
  await open();
  grant.conversationId = projects.states[0].conversationId;
  await expect(start()).rejects.toThrow(/已登记/);
  grant = {
    ...grant,
    id: randomUUID(),
    messageId: randomUUID(),
    tasks: [{ ...task('C'), sessionId, lastId: round!.id, candidateId: round!.id, candidateHead: round!.head }],
  };
  await start();
  const second = await finish();
  expect(second, second.message).toMatchObject({
    phase: 'completed',
    calls: 1,
    tasks: [{ round: { continuity: 'verified', from: round!.head } }],
  });
  expect(codex.calls).toHaveLength(2);
  expect(codex.calls[1].opts.resumeId).toBeTruthy();
  expect(codex.calls[1].opts.cwd).toBe(codex.calls[0].opts.cwd);
  expect(list().sessions[0].draft).toBe('我的草稿');
  expect(confirm).not.toHaveBeenCalled();
}, 60000);

it('passes only a proven new upstream version, then combines without writing the project', async () => {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  grant.afterFirst = true;
  grant.combine = true;
  await start();
  const result = await finish();
  expect(result, result.message).toMatchObject({
    phase: 'completed',
    calls: 2,
    combination: { phase: 'pending', canReview: true },
  });
  expect(result.tasks[1].round!.from).toBe(result.tasks[0].round!.head);
  expect(codex.calls[1].opts.resumeId).toBeUndefined();
  expect(existsSync(join(codex.calls[1].opts.cwd, 'A.txt'))).toBe(true);
  expect(existsSync(join(dir, 'A.txt'))).toBe(false);
  await open();
  expect((await status()).combination?.id).toBe(result.combination!.id);
  expect((await usageReport(dir)).records).toHaveLength(2);
}, 60000);

it('allows only one real dispatch when two independent tasks compete for the final daily slot', async () => {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 1 });
  await start();
  const result = await finish();
  expect(result).toMatchObject({ calls: 1, phase: 'failed' });
  expect(codex.calls).toHaveLength(1);
  expect(result.tasks.filter((t) => t.phase === 'pending')).toHaveLength(1);
}, 60000);

function pair(dependent = false) {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  grant.afterFirst = dependent;
  grant.combine = true;
}
const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 18000, interval: 50 });
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

it('never executes, creates sessions, or runs the claim twice when the shared claim throws', async () => {
  hooks.claim.mockImplementationOnce(() => {
    throw Error('计划已处理');
  });
  await expect(start()).rejects.toThrow('计划已处理');
  expect((await status()).phase).toBe('failed');
  await expect(start()).rejects.toThrow(/已登记/);
  expect(hooks.claim).toHaveBeenCalledTimes(1);
  expect(list().sessions).toHaveLength(0);
  expect(codex.calls).toHaveLength(0);
});

it('checks identity, deadline, branch, task and existing session versions before claiming', async () => {
  pair();
  for (const delta of [
    { projectKey: 'f'.repeat(64) },
    { conversationId: randomUUID() },
    { expiresAt: 1 },
    { base: '1'.repeat(40) },
    { ref: 'refs/heads/feature' },
    { callLimit: 1 },
    { tasks: [task('A'), task('A')] },
    { tasks: [task('A'), { ...task('B'), fingerprint: '0'.repeat(64) }] },
    { tasks: [task('A'), { ...task('B'), sessionId: randomUUID() }] },
  ]) {
    await expect(center.startCoordination(dir, { ...grant, ...delta }, hooks)).rejects.toThrow();
  }
  expect(hooks.claim).not.toHaveBeenCalled();
  expect(list().sessions).toHaveLength(0);
  await expect(center.coordinationStatus(dir, '../escape')).rejects.toThrow();
  expect(codex.calls).toHaveLength(0);
});
it('accepts a draft on a dirty worktree without a Git base and preflights the entire append', async () => {
  pair();
  grant.ref = grant.base = '';
  writeFileSync(join(dir, 'README.md'), 'pending');
  const s = center.command(dir, {
    type: 'create',
    projectKey: grant.projectKey,
    member: 'codex',
    fingerprint: grant.tasks[0].fingerprint,
  }).sessions[0];
  grant.tasks[1].sessionId = s.id;
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: s.id, text: 'x'.repeat(16000) });
  await expect(start(true)).rejects.toThrow(/16000/);
  expect(list().sessions).toHaveLength(1);
  expect(hooks.claim).not.toHaveBeenCalled();
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: s.id, text: 'old' });
  expect((await start(true)).phase).toBe('draft');
  expect(list().groups).toHaveLength(0);
  expect(codex.calls).toHaveLength(0);
});

it('keeps unrelated independent work running when one side is stopped and receives a late success', async () => {
  pair();
  const both = gate();
  const plain = handler;
  handler = async (p, o) => {
    if (p.endsWith('A')) {
      await new Promise<void>((resolve) => o.signal!.addEventListener('abort', () => resolve(), { once: true }));
      return { text: 'late', sessionId: randomUUID() };
    }
    await both.wait;
    return plain(p, o);
  };
  const first = await start();
  try {
    await until(() => expect(codex.calls).toHaveLength(2));
    expect((await status()).calls).toBe(2);
    expect(new Set(codex.calls.map((c) => c.opts.cwd)).size).toBe(2);
    await expect(center.stopCoordination(dir, grant.id, 'other')).rejects.toThrow();
    await center.stopCoordination(dir, grant.id, 'A');
    await until(async () => expect((await status()).tasks[0].phase).toBe('stopped'));
    expect(codex.calls.find((c) => c.prompt.endsWith('B'))!.opts.signal!.aborted).toBe(false);
    expect(first.tasks[0].phase).toBe('queued');
  } finally {
    both.release();
  }
  const r = await finish();
  expect(r).toMatchObject({ phase: 'stopped', calls: 2, tasks: [{ phase: 'stopped' }, { phase: 'pending' }] });
  expect(r.tasks[0].round?.head).toBeUndefined();
  expect(r.combination).toBeUndefined();
}, 60000);

it('does not run downstream or combine on a no-op upstream response', async () => {
  pair(true);
  handler = () => ({ sessionId: randomUUID(), text: 'already done' });
  await start();
  const r = await finish();
  expect(r).toMatchObject({ phase: 'failed', calls: 1, tasks: [{ phase: 'failed' }, { phase: 'blocked' }] });
  expect(codex.calls).toHaveLength(1);
  expect(r.combination).toBeUndefined();
});
it('blocks a second manual route while waiting and stops during asynchronous validation', async () => {
  const blocked = gate();
  hooks.validate.mockImplementationOnce(() => blocked.wait);
  const r = await start();
  try {
    await expect(start()).rejects.toThrow(/已有委托/);
    expect(() =>
      center.command(dir, {
        type: 'run',
        projectKey: grant.projectKey,
        id: r.tasks[0].sessionId!,
        fingerprint: grant.tasks[0].fingerprint,
        text: 'other',
      }),
    ).toThrow(/委托/);
    center.stopAllCoordinations();
    await vi.waitFor(() => expect(center.isCoordinating(dir)).toBe(false), { timeout: 1500 });
  } finally {
    blocked.release();
  }
  expect((await finish()).phase).toBe('stopped');
  expect(codex.calls).toHaveLength(0);
});
it('cancels before dispatch without occupying a slot for a queued worker', async () => {
  pair();
  const blocked = gate();
  const consultation = withConsultationSlot(
    grant.projectKey,
    'codex',
    new AbortController().signal,
    () => {},
    () => blocked.wait,
  );
  try {
    await start();
    await until(async () => expect((await status()).tasks.map((t) => t.phase)).toEqual(['waiting', 'waiting']));
    await center.stopCoordination(dir, grant.id, 'B');
    await until(async () => expect((await status()).tasks[1].phase).toBe('stopped'));
    expect((await status()).calls).toBe(0);
    expect((await usageReport(dir)).records).toHaveLength(0);
  } finally {
    blocked.release();
    await consultation;
  }
  const result = await finish();
  expect(result).toMatchObject({ phase: 'stopped', calls: 1, tasks: [{ phase: 'pending' }, { phase: 'stopped' }] });
  expect(codex.calls).toHaveLength(1);
}, 60000);

it('revalidates a changed project on wakeup before the first metered call', async () => {
  const blocked = gate();
  const consultation = withConsultationSlot(
    grant.projectKey,
    'codex',
    new AbortController().signal,
    () => {},
    () => blocked.wait,
  );
  try {
    await start();
    await until(async () => expect((await status()).tasks[0].round?.activity).toContain('等待成员执行'));
    writeFileSync(join(dir, 'README.md'), 'unapproved changes');
  } finally {
    blocked.release();
    await consultation;
  }
  expect(await finish()).toMatchObject({ phase: 'failed', calls: 0 });
  expect(codex.calls).toHaveLength(0);
});

it('recovers an interrupted reservation on reload without launching a second model or guessing receipt', async () => {
  const block = gate();
  handler = async () => {
    await block.wait;
    return { sessionId: randomUUID(), text: 'late' };
  };
  await start();
  try {
    await until(() => expect(codex.calls).toHaveLength(1));
    const other = new WorkCenter(projects, confirm);
    expect(await other.coordinationStatus(dir, grant.id)).toMatchObject({
      phase: 'interrupted',
      calls: 1,
      tasks: [{ phase: 'interrupted' }],
    });
    expect(codex.calls).toHaveLength(1);
    await center.stopCoordination(dir, grant.id);
  } finally {
    block.release();
  }
  expect((await finish()).phase).toBe('stopped');
  expect(codex.calls).toHaveLength(1);
});

it.each([false, undefined])('refunds only an explicit non-dispatch (%s)', async (dispatched) => {
  handler = () => ({ ok: false, dispatched, error: 'could not complete' });
  await start();
  const charged = dispatched === false ? 0 : 1;
  expect(await finish()).toMatchObject({ phase: 'failed', calls: charged });
  expect((await usageReport(dir)).records).toHaveLength(charged);
});

it('retains per-use approval and the grant ceiling during assistance', async () => {
  handler = () => ({
    sessionId: randomUUID(),
    text: 'AGENT_HUB_REQUEST {"kind":"choice","question":"范围？","options":["全部","仅活跃"]}',
  });
  await start();
  await until(() => expect(projects.states[0].requests?.length).toBe(1));
  const req = projects.states[0].requests![0];
  await projects.respond(
    dir,
    grant.conversationId,
    { id: req.id, action: 'answer', selection: [1] },
    async () => 'worktree',
  );
  expect(await finish()).toMatchObject({ phase: 'failed', calls: 1 });
  expect(codex.calls).toHaveLength(1);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect((await usageReport(dir)).records).toHaveLength(1);
}, 60000);

it.runIf(process.platform === 'darwin')(
  'charges accepted live guidance against the same grant and blocks another send',
  async () => {
    grant.tasks[0].liveInput = true;
    grant.callLimit = 2;
    const block = gate();
    const plain = handler;
    const steer = vi.fn(async () => ({ ok: true, dispatched: true, message: 'ok' }));
    handler = async (p, o) => {
      steeringListener(o)!(steer);
      await block.wait;
      return plain(p, o);
    };
    const initial = await start();
    const id = initial.tasks[0].sessionId!;
    try {
      await until(async () => expect((await status()).tasks[0].round?.canSteer).toBe(true));
      const requestId = (await status()).tasks[0].round!.id;
      const send = (text: string) => {
        center.command(dir, { type: 'draft', id, projectKey: grant.projectKey, text });
        return center.request(dir, {
          type: 'steer',
          id,
          requestId,
          projectKey: grant.projectKey,
          fingerprint: grant.tasks[0].fingerprint,
          guidanceId: randomUUID(),
          text,
        });
      };
      await send('first');
      await expect(send('next')).rejects.toThrow(/额度/);
      expect(steer).toHaveBeenCalledTimes(1);
      expect(list().sessions[0].draft).toBe('next');
      expect((await status()).calls).toBe(2);
    } finally {
      block.release();
    }
    expect(await finish()).toMatchObject({ phase: 'completed', calls: 2, tasks: [{ round: { calls: 2 } }] });
    expect((await usageReport(dir)).records).toHaveLength(2);
  },
  60000,
);

it('expires a pending authorization without accepting a later validation reply', async () => {
  const block = gate();
  hooks.validate.mockImplementationOnce(() => block.wait);
  grant.expiresAt = Date.now() + 2000;
  try {
    await start();
    await until(() => expect(center.isCoordinating(dir)).toBe(false));
    expect(await status()).toMatchObject({ phase: 'stopped', calls: 0, message: expect.stringContaining('到期') });
  } finally {
    block.release();
  }
  expect(codex.calls).toHaveLength(0);
});

it.each([1, 2])(
  'enforces the grant on each Hub model request with a %i-call ceiling',
  async (callLimit) => {
    vi.stubEnv('AGENT_HUB_API_BASE', 'https://independent.example.invalid/v1');
    vi.stubEnv('AGENT_HUB_API_MODEL', 'independent-test');
    vi.stubEnv('AGENT_HUB_API_KEY', 'fixture-key');
    saveTeam(dir, { lead: 'codex', enabledAgents: ['codex', 'compatible'], review: false });
    await verifyEngine(
      dir,
      'compatible',
      async () => true,
      () =>
        async ({ messages }) => {
          const last = messages.at(-1)!;
          const ok = { ok: true, stdout: '', stderr: '', exitCode: 0, durationMs: 1, text: '' };
          if (last.role === 'tool') return { ...ok, text: JSON.parse(last.content).receipt };
          const nonce = last.content.match(/nonce "([^"]+)"/)![1];
          return { ...ok, calls: [{ id: 'p1', name: 'hub_probe', arguments: { nonce } }] };
        },
      () => {},
    );
    const fallback = new MockAdapter('compatible', () => ({ text: 'wrong route' }));
    let count = 0;
    const request = vi.fn(async () => {
      count++;
      const message =
        count === 1
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'a',
                  type: 'function',
                  function: {
                    name: 'create_file',
                    arguments: JSON.stringify({ path: 'result.txt', content: 'created' }),
                  },
                },
              ],
            }
          : { role: 'assistant', content: 'done' };
      return Response.json({
        choices: [{ finish_reason: count === 1 ? 'tool_calls' : 'stop', message }],
        usage: { total_tokens: 5 },
      });
    });
    vi.stubGlobal('fetch', request);
    projects = new ProjectSessions(
      () => {},
      async (path) => Hub.open(path, { adapters: { codex, compatible: fallback } }),
      async () => true,
    );
    await projects.open(dir);
    center = new WorkCenter(projects, confirm);
    const m = list().members.find((m) => m.id === 'compatible')!;
    expect(m?.engine).toBe('hub');
    grant = {
      ...grant,
      conversationId: projects.states[0].conversationId,
      callLimit,
      tasks: [{ ...task('A'), member: m.id, label: m.label, fingerprint: m.fingerprint }],
    };
    await start();
    const result = await finish();
    expect(result, result.message).toMatchObject({
      phase: callLimit === 1 ? 'failed' : 'completed',
      calls: callLimit,
      tasks: [{ round: { calls: callLimit } }],
    });
    expect(request).toHaveBeenCalledTimes(callLimit);
    if (callLimit === 1) expect(result.message).toContain('额度');
    expect((await usageReport(dir)).records.filter((r) => r.kind === 'task')).toHaveLength(callLimit);
    expect(existsSync(join(dir, 'result.txt'))).toBe(false);
    expect(fallback.calls).toHaveLength(0);
    expect(codex.calls).toHaveLength(0);
  },
  60000,
);

it('requires the same pinned candidate for a draft and preserves it on append', async () => {
  await start();
  const first = await finish();
  const { round, sessionId } = first.tasks[0];
  grant = {
    ...grant,
    id: randomUUID(),
    messageId: randomUUID(),
    tasks: [{ ...task('B'), sessionId, lastId: round!.id, candidateId: round!.id }],
  };
  await expect(start()).rejects.toThrow();
  await expect(start(true)).rejects.toThrow();
  grant.tasks[0].candidateHead = '1'.repeat(40);
  await expect(start(true)).rejects.toThrow();
  grant.tasks[0].candidateHead = round!.head;
  writeFileSync(join(dir, 'README.md'), 'uncommitted edits');
  grant.base = grant.ref = '';
  expect(await start(true)).toMatchObject({ phase: 'draft', calls: 0 });
  expect(list().sessions[0].draft).toBe('work B');
  expect(list().sessions[0].candidateId).toBe(round!.id);
  expect(codex.calls).toHaveLength(1);
});

it.each([true,false])('asks before dispatching the next member after reaching a shared token alert (%s)', async allow => {
  grant.tasks.push(task('B'));
  grant.afterFirst = true;
  grant.callLimit = 2;
  grant.tokenAlert = 7;
  const confirmBudget = vi.fn(async () => allow);
  await center.startCoordination(dir, grant, { ...hooks, confirmBudget });
  const result = await finish();
  expect(confirmBudget).toHaveBeenCalledTimes(1);
  expect(confirmBudget).toHaveBeenCalledWith(7, 0, 'Codex', expect.any(AbortSignal));
  expect(result.calls).toBe(allow ? 2 : 1);
  expect(codex.calls).toHaveLength(result.calls);
  expect(result.reportedTokens).toBe(allow ? 14 : 7);
  expect(result.phase).toBe(allow ? 'completed' : 'stopped');
  const report = await usageReport(dir, 'today');
  expect(report.records.map(r=>r.grantId)).toEqual(Array(result.calls).fill(grant.id));
  await open();
  expect((await status()).reportedTokens).toBe(result.reportedTokens);
});
