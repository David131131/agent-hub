import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hub, type AgentRunOptions, type Plan } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { getHistoricalRunDetail } from '../desktop/electron/runs.js';
import { mergeWorkspace, ProjectWorkspace } from '../desktop/src/shared/workspace.js';
import type { WorkspaceUpdate } from '../desktop/src/shared/types.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { open, wait };
}
function untilStopped(signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) resolve();
    else signal?.addEventListener('abort', () => resolve(), { once: true });
  });
}
const plan = (label: string): Plan => ({
  goal: label,
  summary: label,
  tasks: [{ id: 'same-id', title: label, instructions: 'create output.txt', type: 'backend', dependsOn: [] }],
});
const confirm = async () => 'worktree' as const;
const setup = () => {
  const a = makeRepo(),
    b = makeRepo();
  const updates: WorkspaceUpdate[] = [];
  const started = [gate(), gate()];
  const release = [gate(), gate()];
  const agents: MockAdapter[] = [];
  const workers: AgentRunOptions[] = [];
  const factory = async (dir: string) => {
    const i = dir === a ? 0 : 1;
    const label = i ? 'BETA' : 'ALPHA';
    const worker = async (opts: AgentRunOptions) => {
      workers[i] = opts;
      writeFileSync(join(opts.cwd, 'output.txt'), label);
      opts.onOutput?.(label + ' log', 'stdout');
      started[i].open();
      await Promise.race([release[i].wait, untilStopped(opts.signal)]);
      return { text: label };
    };
    const claude = new MockAdapter('claude', (_, opts) =>
      opts.mode === 'worker'
        ? worker(opts)
        : {
            structured: { reply: label, plan: plan(label) },
            sessionId: label,
            costUsd: i ? 22 : 11,
          },
    );
    agents.push(claude);
    const codex = new MockAdapter('codex', (_, opts) =>
      opts.mode === 'worker' ? worker(opts) : { text: label + ' meeting' },
    );
    const gemini = new MockAdapter('gemini', () => ({ text: label + ' report' }));
    return Hub.open(dir, { adapters: { claude, codex, gemini } });
  };
  const sessions = new ProjectSessions((u) => updates.push(u), factory);
  return { a, b, sessions, started, release, workers, updates, agents, factory };
};

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

describe('desktop background projects', () => {
  it('runs two repositories with identical task ids, stops one and saves the other after switching away', async () => {
    const { a, b, sessions, started, release, workers, updates, agents, factory } = setup();
    const [{ workspace: wa }, { workspace: wb }] = await Promise.all([sessions.open(a), sessions.open(b)]);
    sessions.action(a, {type:'toggle-meeting'});
    sessions.action(b, {type:'toggle-meeting'});
    await Promise.all([sessions.chat(a, 'alpha request'), sessions.chat(b, 'beta request')]);
    const idA = wa.state.messages.at(-1)!.id,
      idB = wb.state.messages.at(-1)!.id;
    expect(wa.state.messages.find((m) => m.meeting)?.meeting?.goal).toBe('alpha request');
    expect(wb.state.messages.find((m) => m.meeting)?.meeting?.goal).toBe('beta request');
    expect(() => sessions.execute(b, idA, undefined, confirm)).toThrow('计划');
    const runA = sessions.execute(a, idA, undefined, confirm);
    await started[0].wait;
    expect((await sessions.getRouting(b)).active).toEqual({ codex: 1 });
    const runB = sessions.execute(b, idB, undefined, confirm);
    await Promise.all(started.map((s) => s.wait));
    expect(sessions.states.map((s) => s.activity)).toEqual(['running', 'running']);
    expect(wa.state.liveTasks[0].agent).toBe('codex');
    expect(wb.state.liveTasks[0].agent).toBe('claude');
    expect(wb.state.liveTasks[0].reason).toContain('正在执行');
    expect(wa.state.liveTasks[0].output).toBe('ALPHA log');
    expect(wb.state.liveTasks[0].output).toBe('BETA log');
    expect(wa.state.totalCostUsd).toBe(11);
    expect(wb.state.totalCostUsd).toBe(22);
    expect(wa.state.runId).not.toBe(wb.state.runId);
    expect((await sessions.open(a)).workspace).toBe(wa);
    expect(agents).toHaveLength(2);
    expect(() => sessions.chat(a, 'duplicate')).toThrow('运行');
    expect(() => sessions.action(b, { type: 'reset' })).toThrow('等待');
    await expect(sessions.remove(a, async () => true)).rejects.toThrow('运行');
    sessions.action(a, { type: 'stop', jobId: wb.state.jobId! });
    expect(workers[0].signal?.aborted).toBe(false);
    sessions.action(a, { type: 'stop', jobId: wa.state.jobId! });
    await runA;
    expect(wa.state.notice).toBe('已取消');
    expect(existsSync(join(a, 'output.txt'))).toBe(false);
    expect(readFileSync(join(wa.state.liveTasks[0].keptWorktree!, 'output.txt'), 'utf8')).toBe('ALPHA');
    expect(workers[1].signal?.aborted).toBe(false);
    expect(wb.state.activity).toBe('running');
    release[1].open();
    await runB;
    expect(sessions.busy).toBe(false);
    expect((await sessions.getRouting(a)).active).toEqual({});
    expect(wb.state.delivery?.outcome).toBe('pending');
    expect(wb.state.notice).toBe('待审阅');
    expect(existsSync(join(b, 'output.txt'))).toBe(false);
    const accept = sessions.decide(b, wb.state.runId!, wb.state.delivery!.comparison!.head, 'accept');
    await expect(sessions.decide(b, wb.state.runId!, wb.state.delivery!.comparison!.head, 'accept')).rejects.toThrow(
      '交付',
    );
    await accept;
    expect(wb.state.delivery?.published).toBe(true);
    expect(wb.state.messages.find((m) => m.delivery)?.delivery?.published).toBe(true);
    expect(wb.state.lastReview).toBe('BETA report');
    expect(readFileSync(join(b, 'output.txt'), 'utf8')).toBe('BETA');
    expect(git(b, 'status', '--porcelain')).toBe('');
    expect(getHistoricalRunDetail(wb.state.runId!)?.meta.cwd).toBe(b);
    expect(JSON.stringify(loadWorkspace(a))).not.toContain('BETA');
    expect(JSON.stringify(loadWorkspace(b))).not.toContain('ALPHA');
    expect(loadWorkspace(b)?.lead?.sessionId).toBe('BETA');
    expect(updates.some((u) => u.state.activity === 'reviewing' && u.state.path === b)).toBe(true);
    expect(updates.filter((u) => u.reason === 'run-start')).toHaveLength(2);
    const restored = new ProjectSessions(() => {}, factory);
    const rb = await restored.open(b);
    expect(rb.hub?.lead.sessionId).toBe('BETA');
    expect(rb.workspace.state.liveTasks[0].output).toBe('BETA log');
    expect(rb.workspace.state.messages.at(-1)?.content).toBe('BETA report');
  }, 15000);

  it('persists one-off assignments per plan, applies them and retains the actual choice after a restart', async () => {
    const { a, b, sessions, release, factory } = setup();
    const { workspace } = await sessions.open(a);
    await sessions.chat(a, 'select');
    const messageId = workspace.state.messages.at(-1)!.id;
    const change = { type: 'assign', messageId, taskId: 'same-id' } as const;
    expect(() => sessions.action(a, { ...change, taskId: 'unknown', agent: 'claude' })).toThrow('任务');
    sessions.action(a, { ...change, agent: 'claude' });
    sessions.action(a, change);
    expect(workspace.state.messages.at(-1)?.overrides).toEqual({});
    sessions.action(a, { ...change, agent: 'claude' });
    await sessions.open(b);
    expect(() => sessions.action(b, change)).toThrow('计划');
    const restored = new ProjectSessions(() => {}, factory);
    const { workspace: reopened } = await restored.open(a);
    expect(reopened.state.messages.at(-1)?.overrides).toEqual({ 'same-id': 'claude' });
    release[0].open();
    await restored.execute(a, messageId, undefined, confirm);
    expect(reopened.state.liveTasks[0].agent).toBe('claude');
    expect(loadWorkspace(a)?.messages.find((m) => m.id === messageId)?.assignments?.['same-id']).toMatchObject({
      agent: 'claude',
      reason: expect.stringContaining('手动指定'),
    });
    expect(() => restored.action(a, change)).toThrow('计划');
    await restored.chat(a, 'next');
    expect(reopened.state.messages.at(-1)?.overrides).toBeUndefined();
  }, 10000);

  it('keeps a pending plan and previous board when the execution dialog is dismissed', async () => {
    const { a, sessions, release } = setup();
    const { workspace: w } = await sessions.open(a);
    await sessions.chat(a, 'go');
    release[0].open();
    const first = w.state.messages.at(-1)!.id;
    await sessions.execute(a, first, undefined, confirm);
    const before = w.state;
    expect(() => sessions.execute(a, first, undefined, confirm)).toThrow('计划');
    await sessions.chat(a, 'next');
    const id = w.state.messages.at(-1)!.id;
    await sessions.execute(a, id, undefined, async () => {
      throw new Error('已返回计划，未运行任务。');
    });
    expect(w.state.liveTasks).toBe(before.liveTasks);
    expect(w.state.runId).toBe(before.runId);
    expect(w.state.messages.at(-1)?.planDecision).toBe('pending');
    expect(w.state.activity).toBe('idle');
  }, 10000);

  it('guards nested and symlinked directories and releases them on cancellation', async () => {
    const { a, sessions } = setup();
    const child = join(a, 'child');
    const alias = join(tempDir(), 'alias');
    mkdirSync(child);
    symlinkSync(a, alias);
    const { workspace: w } = await sessions.open(a);
    await sessions.chat(a, 'go');
    const pending = sessions.execute(a, w.state.messages.at(-1)!.id, undefined, async (_, signal) => {
      await untilStopped(signal);
      return 'worktree';
    });
    expect(() => sessions.assertFree(alias)).toThrow('运行');
    expect(() => sessions.assertFree(child)).toThrow('运行');
    sessions.stopAll();
    await pending;
    expect(sessions.busy).toBe(false);
    expect(() => sessions.assertFree(alias)).not.toThrow();
    expect(w.state.notice).toBe('已取消');
    expect(w.state.messages.find((m) => m.plan)?.planDecision).toBe('pending');
  });

  it('deduplicates concurrent opens, preserves memory per project and invalidates old session ids on reset', async () => {
    const { a, b, sessions, agents } = setup();
    const [a1, a2, b1] = await Promise.all([sessions.open(a), sessions.open(a), sessions.open(b)]);
    expect(a1.hub).toBe(a2.hub);
    expect(agents).toHaveLength(2);
    await sessions.chat(a, 'alpha');
    await sessions.chat(b, 'beta');
    sessions.action(a, { type: 'reset' });
    expect(loadWorkspace(a)?.messages).toEqual([]);
    expect(a1.hub?.lead.history).toEqual([]);
    expect(a1.hub?.lead.sessionId).toBeUndefined();
    expect(b1.hub?.lead.sessionId).toBe('BETA');
    expect(loadWorkspace(b)?.messages.length).toBeGreaterThan(0);
    await sessions.chat(a, 'fresh');
    expect(agents[0].calls.at(-1)?.opts.resumeId).toBeFalsy();
  });

  it('keeps an active job on its original configuration while another project is opened', async () => {
    const { a, b, sessions, started, release } = setup();
    const { workspace: w, hub } = await sessions.open(a);
    await sessions.chat(a, 'go');
    const run = sessions.execute(a, w.state.messages.at(-1)!.id, undefined, confirm);
    await started[0].wait;
    writeFileSync(join(process.env.AGENT_HUB_HOME!, 'config.json'), JSON.stringify({ concurrency: 1, review: false }));
    const other = await sessions.open(b);
    expect(other.hub?.config.concurrency).toBe(1);
    expect((await sessions.open(a)).hub).toBe(hub);
    expect(hub?.config.concurrency).toBe(3);
    release[0].open();
    await run;
    expect(w.state.lastReview).toBe('ALPHA report');
  }, 10000);

  it('rejects late events, stale stop commands and stale open responses', async () => {
    const updates: WorkspaceUpdate[] = [];
    const w = new ProjectWorkspace(
      '/demo',
      null,
      (u) => updates.push(u),
      () => {},
    );
    const stale = w.state;
    let late = () => {};
    const pending = w.chat('request', undefined, async ({ emit, signal }) => {
      late = () => emit({ type: 'meeting-start', goal: 'late', participants: [], proposal: '' });
      await untilStopped(signal);
      throw new Error('stopped');
    });
    const old = w.state.jobId!;
    w.action({ type: 'stop', jobId: old }, () => {});
    await pending;
    await w.chat('follow up', undefined, async ({ signal }) => {
      late();
      w.action({ type: 'stop', jobId: old }, () => {});
      expect(signal.aborted).toBe(false);
      return { reply: 'success', plan: null, planErrors: [], totalCostUsd: 1 };
    });
    expect(w.state.messages.some((m) => m.meetingLive)).toBe(false);
    expect(w.state.notice).toBe('新回复');
    const current = mergeWorkspace({}, w.state);
    expect(mergeWorkspace(current, stale)).toBe(current);
    expect(updates.filter((e) => e.reason === 'finished')).toHaveLength(2);
    w.action({ type: 'read', revision: stale.revision }, () => {});
    expect(w.state.notice).toBe('新回复');
    w.action({ type: 'read', revision: w.state.revision }, () => {});
    expect(w.state.notice).toBeUndefined();
  });

  it('surfaces a save failure while still delivering the response to the in-memory session', async () => {
    const w = new ProjectWorkspace(
      '/demo',
      null,
      () => {},
      () => {
        throw new Error('disk full');
      },
    );
    await w.chat('request', undefined, async () => ({ reply: 'ok', plan: null, planErrors: [], totalCostUsd: 0 }));
    expect(w.state.messages.at(-1)?.content).toBe('ok');
    expect(w.state.saveError).toContain('disk full');
    expect(w.busy).toBe(false);
  });
});
