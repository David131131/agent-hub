import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tempDir } from './helpers.js';
import { guidanceBridge, type Guide } from '../desktop/electron/workSessions/guidance.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { dailyBudget, saveUsageSettings } from '../src/core/usageStore.js';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';

let dir: string, home: string;
beforeEach(() => {
  home = tempDir();
  dir = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 1 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { recursive: true, force: true });
});

function setup() {
  const text = '保留现有接口';
  const round: WorkRound = {
    id: '20261225-121212-bbbb',
    taskId: 'work',
    phase: 'running',
    activity: [],
    files: [],
    checks: [],
    started: 1,
    liveInput: true,
    prompt: '修改首页',
    message: '正在执行',
  };
  const session: WorkSession = {
    id: randomUUID(),
    title: '首页',
    member: { id: 'codex', label: 'Codex', engine: 'native', fingerprint: 'a'.repeat(64), resume: 'native' },
    updated: 1,
    draft: text,
    rounds: [round],
  };
  const stop = new AbortController();
  const request: Parameters<Guide>[0] = {
    type: 'steer',
    id: session.id,
    projectKey: 'b'.repeat(64),
    fingerprint: session.member.fingerprint,
    requestId: round.id,
    guidanceId: randomUUID(),
    text,
  };
  const confirm = vi.fn(async () => true);
  const check = vi.fn(async () => {});
  let active: Guide | undefined;
  const bridge = guidanceBridge({
    dir,
    round,
    session,
    signal: stop.signal,
    confirm,
    check,
    notify: vi.fn(),
    save: vi.fn(),
    setGuide: (g) => {
      active = g;
    },
  });
  const handle = vi.fn(async () => ({ ok: true, dispatched: true, message: 'ok' }));
  bridge.bind(handle);
  return { bridge, request, stop, check, confirm, round, session, handle, send: active! };
}
it('limits the IPC to an exact round and strictly bounded text', () => {
  const { request } = setup();
  expect(() => validateIpc('hub:workSessions', [dir, request])).not.toThrow();
  for (const invalid of [
    { text: ' ' },
    { text: 'x'.repeat(4001) },
    { threadId: 'x' },
    { requestId: 'last' },
    { guidanceId: '1' },
  ])
    expect(() => validateIpc('hub:workSessions', [dir, { ...request, ...invalid }])).toThrow();
});
it('consumes one slot on acknowledgment, clears only the matching draft, never resends', async () => {
  const x = setup();
  await x.send(x.request);
  expect(x.round.guidance?.[0].status).toBe('received');
  expect(x.session.draft).toBe('');
  expect(dailyBudget(dir).remaining).toBe(0);
  x.session.draft = x.request.text;
  await expect(x.send(x.request)).rejects.toThrow();
  await expect(x.send({ ...x.request, guidanceId: randomUUID() })).rejects.toThrow();
  expect(x.handle).toHaveBeenCalledTimes(1);
});
it.each(['decline', 'late', 'edit', 'member', 'owner', 'local-only', 'cancel'])(
  'rejects stale or unauthorised guidance before dispatch (%s)',
  async (mode) => {
    const x = setup();
    x.confirm.mockImplementation(async () => {
      if (mode === 'late') x.round.phase = 'checking';
      if (mode === 'edit') x.session.draft = '新草稿';
      if (mode === 'member') x.session.member.fingerprint = 'c'.repeat(64);
      if (mode === 'owner') x.bridge.bind(vi.fn());
      if (mode === 'local-only') saveUsageSettings(dir, { mode: 'local-only', dailyLimit: 1 });
      if (mode === 'cancel') x.stop.abort();
      return mode !== 'decline';
    });
    await expect(x.send(x.request)).rejects.toThrow();
    expect(x.handle).not.toHaveBeenCalled();
    expect(dailyBudget(dir).remaining).toBe(1);
    expect(x.session.draft).toBeTruthy();
  },
);
it('releases only a definite non-dispatch and preserves the draft', async () => {
  const x = setup();
  x.handle.mockResolvedValue({ ok: false, dispatched: false, message: 'closed' });
  await x.send(x.request);
  expect(x.round.guidance?.[0].status).toBe('rejected');
  expect(x.session.draft).toBe(x.request.text);
  expect(dailyBudget(dir).remaining).toBe(1);
});
it('treats an ambiguous send as unknown without exposing native errors', async () => {
  const x = setup();
  x.handle.mockRejectedValue(Error('sensitive log'));
  await x.send(x.request);
  expect(x.round.guidance?.[0].status).toBe('unknown');
  expect(JSON.stringify(x.round.guidance)).not.toContain('sensitive');
  expect(x.session.draft).toBe(x.request.text);
  expect(dailyBudget(dir).remaining).toBe(0);
});
it('cancels a stale acknowledgement, protects newer edits, and drains the meter before close', async () => {
  const x = setup();
  let finish!: () => void;
  x.handle.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { ok: true, dispatched: true, message: 'late' };
  });
  const first = x.send(x.request);
  await vi.waitFor(() => expect(x.handle).toHaveBeenCalled());
  expect(() => x.send(x.request)).toThrow();
  x.session.draft = '下一轮';
  const close = x.bridge.close();
  finish();
  await Promise.all([first, close]);
  expect(x.session.draft).toBe('下一轮');
  expect(x.round.guidance?.[0].status).toBe('unknown');
  expect(dailyBudget(dir).remaining).toBe(0);
});
