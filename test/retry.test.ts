import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpSync, renameSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigSchema,
  Hub,
  RoutingPool,
  executePlan,
  failedRetry,
  normalizePlan,
  projectHistory,
  runWithRetries,
  transientFailure,
  type AgentId,
  type HubEvent,
  type TaskRetry,
} from '../src/core/index.js';
import { getHistoricalRunDetail } from '../desktop/electron/runs.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { MockAdapter, git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());
const available = new Set<AgentId>(['codex', 'claude', 'gemini']);
const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  type: 'backend',
  instructions: 'write file',
  dependsOn,
});
const one = normalizePlan({ tasks: [task('job')] }).plan!;
function setup(cwd: string, codex: MockAdapter, maxTaskRetries = 1) {
  return {
    cwd,
    available,
    config: ConfigSchema.parse({ review: false, maxTaskRetries }),
    adapters: {
      codex,
      claude: new MockAdapter('claude', () => ({ ok: false, error: 'unexpected' })),
      gemini: new MockAdapter('gemini', () => ({ ok: false, error: 'unexpected' })),
    },
  };
}

describe('bounded worker retries', () => {
  it('recognizes temporary transport failures, excludes permanent failures and keeps quota handoff separate', () => {
    expect(ConfigSchema.parse({}).maxTaskRetries).toBe(1);
    expect(ConfigSchema.safeParse({ maxTaskRetries: 4 }).success).toBe(false);
    for (const message of [
      'ECONNRESET',
      'fetch failed',
      'socket hang up',
      'HTTP 503',
      'status code: 502',
      '504 Gateway Timeout',
      '网络连接失败。',
    ]) {
      expect(transientFailure(message), message).toBeTruthy();
    }
    for (const message of [
      '超时，已停止',
      'permission denied: network error',
      'quota exceeded: fetch failed',
      'HTTP 429',
      'HTTP 401 fetch failed',
      'invalid_json_schema',
      'tests failed at line 503',
      'tests failed: expected HTTP 503',
      '未登录',
      'missing command',
      'test timeout',
      'compile failed',
    ]) {
      expect(transientFailure(message), message).toBeUndefined();
    }
  });

  it('continues in the same copy, keeps prior changes and spends one shared timeout and retry budget', async () => {
    const cwd = makeRepo();
    const events: HubEvent[] = [];
    const codex = new MockAdapter('codex', (_, opts) => {
      if (codex.calls.length === 1) {
        writeFileSync(join(opts.cwd, 'partial.txt'), 'first');
        throw new Error('ECONNRESET');
      }
      writeFileSync(join(opts.cwd, 'rest.txt'), 'second');
      return { text: 'done' };
    });
    const run = await executePlan(one, { ...setup(cwd, codex), onEvent: (e) => events.push(e) });
    expect(run.ok).toBe(true);
    expect(codex.calls).toHaveLength(2);
    expect(codex.calls[0].opts.cwd).toBe(codex.calls[1].opts.cwd);
    expect(codex.calls[1].opts.timeoutMs!).toBeLessThan(codex.calls[0].opts.timeoutMs!);
    expect(codex.calls[1].prompt).toContain('partial.txt');
    expect(readFileSync(join(cwd, 'partial.txt'), 'utf8')).toBe('first');
    expect(readFileSync(join(cwd, 'rest.txt'), 'utf8')).toBe('second');
    expect(events.filter((e) => e.type === 'task-retry').map((e) => e.retry.started)).toEqual([false, true]);
    expect(run.results[0].retries).toMatchObject([
      { agent: 'codex', number: 1, started: true, partialFiles: ['partial.txt'] },
    ]);
    const log = readFileSync(join(run.logDir, 'job-codex.log'), 'utf8');
    expect(log).toContain('开始重试');
    expect(log).toContain('ECONNRESET');
    expect((await projectHistory(cwd))?.backend?.codex).toEqual({ ok: 1, total: 1 });
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
  }, 15000);

  it('does not retry arbitrary failures, disabled retries or in-place changes', async () => {
    const codex = new MockAdapter('codex', () => ({ ok: false, error: 'HTTP 503' }));
    const cwd = tempDir();
    const run = await executePlan(one, setup(cwd, codex));
    expect(codex.calls).toHaveLength(1);
    expect(run.results[0].retries).toBeUndefined();
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
    const disabled = await executePlan(one, setup(makeRepo(), codex, 0));
    expect(disabled.results[0].retries).toBeUndefined();
    expect(codex.calls).toHaveLength(2);
    expect(await projectHistory(codex.calls[0].opts.cwd)).toEqual({});
    const denied = new MockAdapter('codex', () => ({ ok: false, error: 'permission denied', text: 'network error' }));
    await executePlan(one, setup(makeRepo(), denied, 3));
    expect(denied.calls).toHaveLength(1);
  }, 15000);

  it('interrupts the wait immediately and frees the worker without touching the original repo', async () => {
    const cwd = makeRepo();
    const pool = new RoutingPool();
    const ac = new AbortController();
    const codex = new MockAdapter('codex', (_, opts) => {
      writeFileSync(join(opts.cwd, 'partial.txt'), 'tmp');
      return { ok: false, error: 'HTTP 503' };
    });
    const opts = setup(cwd, codex);
    const run = await executePlan(one, {
      ...opts,
      routingPool: pool,
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === 'task-retry') ac.abort();
      },
    });
    expect(run.delivery?.outcome).toBe('cancelled');
    expect(codex.calls).toHaveLength(1);
    expect(run.results[0].retries?.[0].started).toBe(false);
    expect(pool.signals(opts.config).active).toEqual({});
    expect(existsSync(join(cwd, 'partial.txt'))).toBe(false);
    expect(existsSync(join(run.results[0].keptWorktree!, 'partial.txt'))).toBe(true);
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
  }, 10000);

  it('does not reset retry limits on handoff and does not wait past the remaining timeout', async () => {
    const retries: TaskRetry[] = [];
    const worker = new MockAdapter('codex', () => ({ ok: false, error: 'HTTP 503' }));
    const opts = {
      agent: 'codex' as const,
      prompt: 'test',
      retries,
      limit: 1,
      dirtyFiles: async () => [],
      onRetry: () => {},
      run: () => worker.run('', { cwd: '/', mode: 'worker' }),
    };
    await runWithRetries({ ...opts, timeoutMs: 500 });
    expect(retries).toEqual([]);
    const exhausted = await runWithRetries({ ...opts, timeoutMs: 6000 });
    expect(exhausted.ok).toBe(false);
    expect(retries).toHaveLength(1);
    await runWithRetries({ ...opts, agent: 'claude', timeoutMs: 6000 });
    expect(retries).toHaveLength(1);
    expect(worker.calls).toHaveLength(4);
  }, 10000);
});

describe('manual recovery of failed work', () => {
  it('retries just the remaining dependency graph in a fresh isolated run with the delivered context', async () => {
    const cwd = makeRepo();
    const plan = normalizePlan({ tasks: [task('a'), task('b', ['a']), task('c', ['a', 'b'])] }).plan!;
    let fail = true;
    const codex = new MockAdapter('codex', (prompt, opts) => {
      const id = /你的任务：(\w+)/.exec(prompt)![1];
      if (id === 'b' && fail) {
        writeFileSync(join(opts.cwd, 'partial.txt'), 'keep');
        return { ok: false, error: 'compile failed' };
      }
      writeFileSync(join(opts.cwd, id + '.txt'), id);
      return { text: 'summary-' + id };
    });
    const opts = setup(cwd, codex);
    const first = await executePlan(plan, opts);
    expect(first.delivery?.outcome).toBe('partial');
    expect(first.publishedSha).toBe(git(cwd, 'rev-parse', 'HEAD'));
    expect(first.results.map((r) => r.status)).toEqual(['done', 'failed', 'skipped']);
    const retry = failedRetry(first.runId, cwd)!;
    expect(retry.plan.tasks.map((t) => [t.id, t.dependsOn])).toEqual([
      ['b', []],
      ['c', ['b']],
    ]);
    expect(getHistoricalRunDetail(first.runId)?.retryTasks).toEqual(['b', 'c']);
    expect(failedRetry(first.runId, tempDir())).toBeUndefined();
    expect(failedRetry('../' + first.runId, cwd)).toBeUndefined();
    await expect(executePlan(plan, { ...opts, retryRunId: first.runId })).rejects.toThrow('计划');
    fail = false;
    const second = await executePlan(retry.plan, { ...opts, retryRunId: first.runId });
    expect(second.ok).toBe(true);
    expect(second.retryOf).toBe(first.runId);
    expect(second.runId).not.toBe(first.runId);
    expect(codex.calls).toHaveLength(4);
    expect(codex.calls[2].prompt).toContain('summary-a');
    expect(codex.calls[3].prompt).toContain('summary-b');
    expect(existsSync(join(first.results[1].keptWorktree!, 'partial.txt'))).toBe(true);
    expect(existsSync(join(cwd, 'partial.txt'))).toBe(false);
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a');
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c');
    await expect(executePlan(retry.plan, { ...opts, retryRunId: first.runId })).rejects.toThrow('项目版本');
    expect(codex.calls).toHaveLength(4);
  }, 20000);

  it('refuses to retry a failed run after a different directory replaces its project', async () => {
    const cwd = makeRepo();
    const codex = new MockAdapter('codex', () => ({ ok: false, error: 'permanent failure' }));
    const run = await executePlan(one, setup(cwd, codex));
    expect(failedRetry(run.runId, cwd)).toBeDefined();
    renameSync(cwd, cwd + '.moved');
    cpSync(cwd + '.moved', cwd, { recursive: true });
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
  }, 30000);

  it('can use a matching v0.2.2 checkpoint but refuses missing or inconsistent records', async () => {
    const cwd = makeRepo();
    const codex = new MockAdapter('codex', () => ({ ok: false, error: 'not logged in' }));
    const run = await executePlan(one, setup(cwd, codex));
    const result = join(run.logDir, 'result.json');
    const legacy = { ...run, ref: undefined, publishedSha: undefined };
    writeFileSync(result, JSON.stringify(legacy));
    expect(failedRetry(run.runId, cwd)?.ref).toBe('refs/heads/main');
    writeFileSync(result, JSON.stringify({ ...legacy, results: [] }));
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
    writeFileSync(result, JSON.stringify({ ...legacy, results: [{ ...run.results[0], status: 'held' }] }));
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
    writeFileSync(result, JSON.stringify(legacy));
    writeFileSync(join(run.logDir, 'checkpoint.json'), '{}');
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
  }, 10000);

  it('refuses changes in worktree or branch and preserves a prior session on a dismissed retry', async () => {
    const cwd = makeRepo();
    let fail = true;
    const codex = new MockAdapter('codex', (_, opts) => {
      if (fail) return { ok: false, error: 'permanent failure' };
      writeFileSync(join(opts.cwd, 'done.txt'), 'done');
      return { text: 'done' };
    });
    const opts = setup(cwd, codex);
    const first = await executePlan(one, opts);
    expect(first.delivery?.outcome).toBe('failed');
    const retry = failedRetry(first.runId, cwd)!;
    const sessions = new ProjectSessions(
      () => {},
      (dir) => Hub.open(dir, { adapters: opts.adapters }),
    );
    const { workspace } = await sessions.open(cwd);
    await sessions.execute(
      cwd,
      '',
      undefined,
      async (_hub, _signal, _resume, plan) => {
        expect(plan?.tasks).toHaveLength(1);
        throw new Error('已返回计划，未运行任务。');
      },
      first.runId,
    );
    expect(workspace.state.runId).toBeNull();
    expect(workspace.state.activity).toBe('idle');
    git(cwd, 'switch', '-q', '-c', 'different');
    await expect(executePlan(retry.plan, { ...opts, retryRunId: first.runId })).rejects.toThrow('分支');
    git(cwd, 'switch', '-q', 'main');
    writeFileSync(join(cwd, 'scratch.txt'), 'mine');
    await expect(executePlan(retry.plan, { ...opts, retryRunId: first.runId })).rejects.toThrow('工作区');
    expect(codex.calls).toHaveLength(1);
    expect(readFileSync(join(cwd, 'scratch.txt'), 'utf8')).toBe('mine');
    git(cwd, 'add', 'scratch.txt');
    git(cwd, 'commit', '-m', 'updated');
    await expect(sessions.execute(cwd, '', undefined, async () => 'worktree', first.runId)).rejects.toThrow('项目版本');
    expect(workspace.state.activity).toBe('idle');
    expect(codex.calls).toHaveLength(1);
  }, 15000);
});
