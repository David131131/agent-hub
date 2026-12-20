import { describe, expect, it } from 'vitest';
import type { LiveTaskRecord } from '../desktop/src/shared/types.js';
import { studioSlotsForTasks } from '../desktop/src/components/pixel/studioState.js';
import { activityDetails, diagnostic, quietAfterMs, silentFor, waitingFor } from '../desktop/src/components/taskProgress.js';

function task(id: string, extra: Partial<LiveTaskRecord> = {}): LiveTaskRecord {
  return {
    task: { id, title: id, type: 'general', instructions: '', dependsOn: [] },
    waveIndex: 0, agent: 'codex', reason: '', status: 'running', output: '', filesChanged: [],
    ...extra,
  };
}

describe('live workspace', () => {
  it('measures silence from the latest activity or restart, with no invented timestamps', () => {
    const run = task('run', {
      startedAt: 1000, lastOutputAt: 1400,
      steps: [{ agent: 'codex', time: 2300, label: '更新文件' }],
    });
    expect(silentFor(run, quietAfterMs + 2300)).toBe(quietAfterMs);
    expect(silentFor({ ...run, lastOutputAt: 2800 }, 3000)).toBe(200);
    expect(silentFor({ ...run, startedAt: 2900 }, 3000)).toBe(100);
    expect(silentFor(run, 2000)).toBe(0);
    expect(silentFor(task('missing'), quietAfterMs)).toBeUndefined();
    expect(silentFor(run, quietAfterMs + 2300, true)).toBeUndefined();
  });

  it('counts only active work when one agent has both paused and running tasks', () => {
    const paused = task('paused', { startedAt: 0, control: {
      phase: 'paused', reason: '手动暂停', actions: ['resume', 'stop'], targets: [],
      agent: 'codex', token: 'fixture', taskId: 'paused', runId: 'studio',
    } });
    const active = task('active', { lastOutputAt: quietAfterMs });
    expect(studioSlotsForTasks([paused], quietAfterMs)[0]).toMatchObject({
      activeCount: 0, seated: false, waitLabel: '已暂停', waitingText: '手动暂停', quietSeconds: undefined,
    });
    expect(studioSlotsForTasks([paused, active], quietAfterMs)[0]).toMatchObject({
      totalTasks: 2, activeCount: 1, task: active, seated: true, quietSeconds: 0,
    });
    const disabled = { ...paused, control: { ...paused.control!, phase: 'disabled' as const, actions: [] } };
    expect(silentFor(disabled, quietAfterMs)).toBe(quietAfterMs);
  });

  it('does not flag a scheduled retry as a silent worker', () => {
    const retry = task('retry', {
      startedAt: 0,
      retries: [{ agent: 'codex', started: false, number: 2, limit: 3, reason: '连接中断', delayMs: 2000, partialFiles: [] }],
    });
    expect(silentFor(retry, quietAfterMs)).toBeUndefined();
    expect(waitingFor(retry, [retry], new Map(), null, true)).toBe('连接中断 · 等待第 2 次重试');
    expect(studioSlotsForTasks([retry])[0]).toMatchObject({ activeCount: 0, waitLabel: '等待重试' });
  });

  it('gives exact prerequisites priority over serial execution without inventing a worker', () => {
    const running = task('api');
    const queued = task('ui', { status: 'queued' });
    const wait = () => waitingFor(queued, [running, queued], new Map(), 'in-place', true);
    expect(wait()).toContain('原目录串行');
    queued.task.dependsOn = ['api'];
    expect(wait()).toBe('等待前置任务 api');
    running.status = 'done';
    expect(wait()).toBe('等待调度');
  });

  it('counts recognized tool events only and trusts an empty final diff over watch hints', () => {
    const record = task('files', {
      steps: [
        { time: 1, agent: 'codex', label: '开始执行' },
        { time: 2, agent: 'codex', label: '更新文件', files: ['a.ts'] },
        { time: 3, agent: 'codex', label: '更新文件', files: ['b.ts', 'a.ts'] },
      ],
    });
    expect(activityDetails(record).toolSteps).toHaveLength(2);
    expect(activityDetails(record).files).toEqual(['b.ts', 'a.ts']);
    expect(activityDetails({ ...record, status: 'done' }).files).toEqual([]);
    expect(diagnostic(task('failed', { status: 'failed', error: 'timeout private-diagnostic' }))).toBe('执行超时，请查看最后一次工具活动。');
  });
});
