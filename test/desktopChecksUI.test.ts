import { describe, expect, it } from 'vitest';
import type { DesktopCheck, DesktopStep } from '../desktop/src/shared/desktopChecks.js';
import { draftText, isActive, matches, planOf, validStep } from '../desktop/src/components/desktopChecks/model.js';

const steps: DesktopStep[] = [
  { action: 'window', state: 'passed', shot: 'window-id' },
  { action: 'tab', target: '账单', state: 'passed', actual: '已切换' },
  { action: 'search', expected: '测试项目', state: 'failed', actual: '无结果', shot: 'evidence', elapsedMs: 90 },
  { action: 'scroll', state: 'skipped' },
];
const report: DesktopCheck = {
  id: 'report-id', runtimeId: 'instance', dir: '/private/project', runId: 'B',
  phase: 'failed', message: '检查失败', capture: true, startedAt: 1, steps,
};
describe('desktop checks in the trial console', () => {
  it('requires visible labels and exact length limits, with no arbitrary search term', () => {
    expect(validStep({ action: 'window', expected: 'x' })).toBe(false);
    expect(validStep({ action: 'tab', target: '标'.repeat(48) })).toBe(true);
    expect(validStep({ action: 'expand', target: '标'.repeat(49) })).toBe(false);
    expect(validStep({ action: 'assert', expected: '字'.repeat(81) })).toBe(false);
    expect(validStep({ action: 'search', expected: '  ' })).toBe(false);
    expect(validStep({ action: 'search', expected: 'x', target: 'y' })).toBe(false);
    expect(validStep({ action: 'tab', target: '私\u200b人' })).toBe(false);
    expect(validStep({ action: 'assert', expected: 'a\nb' })).toBe(false);
  });

  it('persists steps only, including after a change of action', () => {
    expect(planOf([...steps, { action: 'assert', expected: ' 文本 ', target: '旧标签' }])).toEqual([
      { action: 'window' }, { action: 'tab', target: '账单' },
      { action: 'search', expected: '测试项目' }, { action: 'scroll' }, { action: 'assert', expected: '文本' },
    ]);
  });

  it('preserves prerequisites through the failure and omits later steps', () => {
    expect(planOf(steps, true)).toEqual([{ action: 'window' }, { action: 'tab', target: '账单' }, { action: 'search', expected: '测试项目' }]);
    expect(planOf([{ ...steps[0], state: 'failed' }], true)).toEqual([{ action: 'window' }]);
  });

  it('compares by assertion and occurrence, without guessing ambiguous partial reruns', () => {
    const next = { ...steps[2], state: 'passed' } as const;
    expect(matches(steps, [next], 0)).toBe(steps[2]);
    expect(matches(steps, [{ ...next, expected: '另一个结果' }], 0)).toBeUndefined();
    expect(matches([next, ...steps], [next, next], 1)).toBe(steps[2]);
    expect(matches([next, ...steps], [next], 0)).toBeUndefined();
  });

  it('keeps confirmation and takeover live, and separates incomplete from in-progress', () => {
    expect(isActive({ ...report, phase: 'confirming' })).toBe(true);
    expect(isActive({ ...report, phase: 'manual' })).toBe(true);
    expect(isActive({ ...report, phase: 'incomplete' })).toBe(false);
    expect(isActive(report)).toBe(false);
  });

  it('includes the failed assertion and actual result but no other step, project path or evidence handle', () => {
    const text = draftText(report, 2);
    expect(text).toContain('候选版本 B');
    expect(text).toContain('测试项目');
    expect(text).toContain('无结果');
    expect(text).not.toMatch(/账单|evidence|window-id|report-id|instance|private/);
  });
});
