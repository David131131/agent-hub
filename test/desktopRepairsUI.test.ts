import { describe, expect, it } from 'vitest';
import type { DesktopCheck, DesktopStep } from '../desktop/src/shared/desktopChecks.js';
import type { RepairOffer, RepairRecord, ReplayAttempt } from '../desktop/src/shared/repairs.js';
import { advice, attemptResult, attemptSummary, budgetText, inProgress, prefixLength, preflightInfo,
  repairBlock, repairState, resultAt, statusFilter } from '../desktop/src/components/desktopChecks/repairs.js';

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

const offer: RepairOffer = {
  token: 'local', sourceHead: 'a1', agents: [{ id: 'codex', label: 'Codex', images: true }],
  preflight: { mode: 'automatic', message: '可用', entry: 'main.cjs', electronVersion: '36.4.0', dependencyCount: 0 },
};

describe('desktop repair preflight and retry history', () => {
  it('shows zero dependencies and separates unlimited, blocked and unreadable budgets', () => {
    expect(preflightInfo(offer.preflight!)).toBe('main.cjs · Electron 36.4.0 · 0 项依赖');
    expect(repairBlock(offer)).toBe('');
    expect(budgetText(offer)).toBe('未设上限');
    expect(budgetText({ ...offer, remaining: 0 })).toBe('0 次');
    expect(repairBlock({ ...offer, remaining: 0 })).toContain('已用完');
    expect(budgetText({ ...offer, reason: '读取失败' })).toBe('未能确认');
    expect(repairBlock({ ...offer, remaining: 15, reason: '请检查团队' })).toBe('请检查团队');
    expect(repairBlock({ ...offer, remaining: NaN })).toBeTruthy();
  });

  it('blocks missing offers and stale sources even with a token and available callers', () => {
    for (const change of [{ token: '' }, { sourceHead: '' }, { agents: [] }, { preflight: undefined }]) {
      expect(repairBlock({ ...offer, ...change })).toBeTruthy();
    }
    const stale = { mode: 'stale', message: '版本变化' } as const;
    expect(repairBlock({ ...offer, preflight: stale, remaining: 10 })).toBeTruthy();
    expect(statusFilter({ ...row, preflight: stale })).toBe('stale');
    expect(repairBlock({ ...offer, preflight: { mode: 'manual', message: '缺少依赖' } })).toBe('');
  });

  it('distinguishes opt-in manual repair, a candidate needing manual verification and manual takeover', () => {
    const ready = { ...row, phase: 'ready', after: undefined } as const;
    expect(repairState(ready)).toBe('待复验');
    expect(repairState({ ...ready, manualOnly: true })).toBe('待手动验证');
    expect(statusFilter({ ...ready, preflight: { mode: 'manual', message: '新增依赖' } })).toBe('needsManual');
    expect(statusFilter({ ...row, manualOnly: true })).toBe('passed');
    expect(statusFilter({ ...row, phase: 'checking', manualOnly: true,
      after: { ...row.after!, phase: 'manual' } })).toBe('manual');
  });

  const attempt: ReplayAttempt = {
    phase: 'passed', stage: 'check', total: 4, passed: 4, message: '已完成', partial: false, startedAt: 1, endedAt: 2,
  };
  it('never reports a missing or incomplete check as a full pass', () => {
    expect(attemptResult(attempt)).toBe('复验通过');
    expect(attemptResult({ ...attempt, partial: true })).toBe('所测步骤通过');
    expect(attemptResult({ ...attempt, passed: 3 })).toBe('未完整验证');
    expect(attemptResult({ ...attempt, total: 0, passed: 0 })).toBe('未完整验证');
    expect(attemptResult({ ...attempt, stage: 'window' })).toBe('未执行检查');
    expect(attemptResult({ ...attempt, phase: 'failed' })).toBe('检查未通过');
  });
  it('supplies distinct stage advice and identifies cancelled attempts', () => {
    const stages: ReplayAttempt['stage'][] = ['preflight', 'launch', 'window', 'check', 'cancelled'];
    const messages = stages.map(stage => advice({ ...attempt, stage, phase: 'incomplete' }));
    expect(messages.every(Boolean)).toBe(true);
    expect(new Set(messages).size).toBe(stages.length);
    expect(attemptSummary({ ...attempt, stage: 'cancelled', phase: 'stopped' })).toBe('用户取消');
  });
});
