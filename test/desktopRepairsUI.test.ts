import { describe, expect, it } from 'vitest';
import type { DesktopCheck, DesktopStep } from '../desktop/src/shared/desktopChecks.js';
import type { RepairRecord } from '../desktop/src/shared/repairs.js';
import { inProgress, prefixLength, repairState, resultAt, statusFilter } from '../desktop/src/components/desktopChecks/repairs.js';

const before: DesktopCheck = {
  dir: '/demo', id: 'demo', startedAt: 1, capture: false, phase: 'failed', runtimeId: 'r', message: '',
  steps: [
    { action: 'window', state: 'passed' }, { action: 'tab', target: '账单', state: 'passed' },
    { action: 'search', expected: '测试账单', state: 'failed' }, { action: 'assert', expected: '总计', state: 'skipped' },
  ],
};
const passed: DesktopStep[] = before.steps.map(s => ({...s, state: 'passed'}));
const row: RepairRecord = {
  id: 'repair', phase: 'passed', dir: before.dir, agent: 'codex', sourceHead: '12345', before,
  after: { ...before, steps: passed, phase: 'passed' }, selected: [2],
  startedAt: 2, updatedAt: 3, message: '', canReview: true, canReplay: false, files: [],
};
const withSteps = (steps: DesktopStep[]): RepairRecord => ({ ...row, after: { ...row.after!, steps } });

describe('repair history and coverage', () => {
  it('keeps all prerequisites through the last selected step', () => {
    expect(prefixLength({...row, selected: [2, 0]})).toBe(3);
    expect(resultAt(row, 1)?.target).toBe('账单');
  });
  it('separates subset results from a complete retest in status filters', () => {
    expect(statusFilter(row)).toBe('passed');
    expect(statusFilter({...row, partial: true})).toBe('partial');
    expect(statusFilter(withSteps(passed.slice(0, 3)))).toBe('partial');
    expect(statusFilter(withSteps(passed.slice(0, 2)))).toBe('incomplete');
  });
  it('rejects incomplete or unaligned results even with a success status', () => {
    const changed = withSteps([passed[0], {...passed[1], target: '明细'}, ...passed.slice(2)]);
    expect(resultAt(changed, 1)).toBeUndefined();
    expect(statusFilter(changed)).toBe('incomplete');
    expect(statusFilter({...row, after: undefined})).toBe('incomplete');
    expect(statusFilter(withSteps([...passed.slice(0, 3), {...passed[3], state: 'skipped'}]))).toBe('incomplete');
  });
  it('polls during takeover but stops polling when the run finishes', () => {
    const manual = { ...row, phase: 'checking', after: { ...row.after!, phase: 'manual' } } as const;
    expect(inProgress(manual)).toBe(true);
    expect(repairState(manual)).toBe('等待你操作');
    expect(statusFilter(manual)).toBe('manual');
    expect(inProgress({...manual, phase: 'ready'})).toBe(false);
    expect(repairState({...manual, phase: 'stopped'})).toBe('已停止');
  });
});
