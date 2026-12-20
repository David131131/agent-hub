import { describe, expect, it } from 'vitest';
import {
  byTask,
  dependency,
  identity,
  preferred,
  recoveryScope,
  requestStatus,
  requestSummary,
  taskGroups,
  type Card,
} from '../desktop/src/components/assistance/displayState.js';
import { studioSlotsForTasks } from '../desktop/src/components/pixel/studioState.js';
import type { LiveTaskRecord } from '../desktop/src/shared/types.js';

const task = (
  id: string,
  status: LiveTaskRecord['status'],
  agent: LiveTaskRecord['agent'] = 'codex',
): LiveTaskRecord => ({
  agent,
  task: { id, title: id, instructions: id, type: 'backend', dependsOn: id === 'db' ? ['api'] : [] },
  startedAt: 1,
  output: '',
  filesChanged: [],
  status,
  reason: 'routing',
  waveIndex: 0,
});
const request = (id: string, patch: Partial<Card> = {}): Card => ({
  id,
  created: 1,
  runId: 'run',
  query: { kind: 'input', question: '说明' },
  phase: 'waiting',
  participants: [{ agent: 'codex', title: id, taskId: id }],
  ...patch,
});

describe('assistance presentation', () => {
  it('keeps every task exactly once, including queued or running workers with the same question', () => {
    const tasks = [
      task('api', 'running'),
      task('docs', 'queued', 'claude'),
      task('db', 'queued'),
      task('test', 'running'),
      task('done', 'done'),
      task('merge', 'merging'),
    ];
    const shared = request('login', {
      participants: [...request('api').participants, { agent: 'claude', title: 'docs', taskId: 'docs' }],
    });
    const index = byTask([shared, request('test', { runId: 'obsolete' })], 'run');
    const groups = taskGroups(tasks, index);
    expect(groups.help).toEqual(tasks.slice(0, 2));
    expect(new Set(Object.values(groups).flat())).toEqual(new Set(tasks));
    expect(Object.values(groups).flat()).toHaveLength(tasks.length);
    expect(dependency(tasks[2], tasks)).toBe('等待前置任务 api');
    expect(requestSummary([...new Set(index.values())])).toBe('1 项等待你处理');
    expect(groups.running).toEqual([tasks[3]]);
    expect(groups.merging).toEqual([tasks[5]]);
    expect(groups.finished).toEqual([tasks[4]]);
    expect(tasks[0].status).toBe('running');
  });
  it('seats independent workers and keeps the blocking task clickable on a mixed desk', () => {
    const tasks = [
      task('other', 'running'),
      task('api', 'running'),
      task('notes', 'running', 'claude'),
      task('db', 'queued', 'gemini'),
    ];
    const slots = studioSlotsForTasks(tasks, 100000, (t) => dependency(t, tasks), byTask([request('api')]));
    expect(slots[0]).toMatchObject({
      agent: 'codex',
      activeCount: 1,
      seated: false,
      visualState: 'thinking',
      task: tasks[1],
      waitingText: '另有 1 项执行中',
    });
    expect(slots[0].quietSeconds).toBeUndefined();
    expect(slots[1]).toMatchObject({ agent: 'claude', activeCount: 1, seated: true, visualState: 'working' });
    expect(slots[2]).toMatchObject({ agent: 'gemini', seated: false, waitingText: '等待前置任务 api' });
  });
  it('honors host verification and prioritizes requests requiring action', () => {
    const checking = request('a', { phase: 'checking' });
    const failed = request('b', { verification: { status: 'failed', message: '请重试', retryable: true } });
    const waiting = request('c');
    expect(preferred([checking, waiting, failed])).toBe(failed);
    expect(preferred([checking, waiting])).toBe(waiting);
    expect(requestStatus(failed)).toMatchObject({ label: '验证失败', tone: 'err' });
    expect(requestStatus({ ...failed, phase: 'resuming' }).label).toBe('恢复执行中');
    expect(requestStatus({ ...failed, phase: 'interrupted' }).label).toBe('待恢复');
    expect(requestStatus({ ...waiting, autoVerify: true }).label).toBe('自动检测中');
    expect(requestStatus({ ...waiting, verified: true }).label).toBe('账号已验证');
  });
  it('separates display identity from submission ID and handles unscoped planning', () => {
    const first = request('a', { stableId: 'stable' }),
      resumed = { ...first, id: 'b' };
    expect(identity(first)).toBe(identity(resumed));
    expect(identity(request('legacy'))).toBe('legacy');
    expect(byTask([request('planning', { participants: [{ title: '规划', agent: 'claude' }] })]).size).toBe(0);
  });
  it('only groups interrupted requests in this run and honors recovery refusals', () => {
    const a = request('a', {
      phase: 'interrupted',
      recovery: {
        requestIds: ['a', 'b'],
        taskIds: ['api', 'db'],
        scope: 'run',
        canResume: false,
        reason: '请核对工作目录',
      },
    });
    const cards = [
      a,
      request('b', { phase: 'interrupted' }),
      request('c', { runId: 'other', phase: 'interrupted' }),
      request('d'),
    ];
    expect(recoveryScope(a, cards, true, true)).toMatchObject({
      canResume: false,
      reason: '请核对工作目录',
      resumeCount: 2,
      dismissCount: 1,
      allCount: 2,
    });
    expect(recoveryScope(cards[1], cards, true, true)).toMatchObject({ dismissCount: 3, allCount: 0 });
    expect(recoveryScope({ ...a, direct: true, recovery: undefined }, cards, false, true).canResume).toBe(false);
  });
});
