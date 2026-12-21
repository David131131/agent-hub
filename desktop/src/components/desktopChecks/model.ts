import type { CheckPhase } from '../../shared/checks.js';
import type { DesktopAction, DesktopCase, DesktopCheck, DesktopStep } from '../../shared/desktopChecks.js';
import { DESKTOP_TEST_WORD } from '../../shared/desktopChecks.js';

export const actions: Record<DesktopAction, string> = {
  window: '检查窗口', tab: '切换标签', expand: '展开内容', scroll: '向下滚动',
  search: '搜索「' + DESKTOP_TEST_WORD + '」', assert: '检查文字',
};
export const phases: Record<CheckPhase, string> = {
  confirming: '等待授权', running: '正在验收', paused: '已暂停', manual: '等待你操作',
  stopped: '已停止', passed: '检查通过', failed: '验收失败', incomplete: '未完整验证',
};
export const states = {
  pending: '未验证', running: '检查中', passed: '通过', failed: '失败', skipped: '已跳过', attention: '需确认',
};
export const isActive = (r?: DesktopCheck) => !!r && ['confirming', 'running', 'paused', 'manual'].includes(r.phase);
export const needsTarget = (a: DesktopAction) => a === 'tab' || a === 'expand';
export const needsText = (a: DesktopAction) => a === 'search' || a === 'assert';
export const windowStep: DesktopCase = { action: 'window' };

// Never copy results, screenshot handles or consent into a saved plan or a new run.
export function planOf(steps: (DesktopCase | DesktopStep)[], failedOnly = false): DesktopCase[] {
  // A failed search or assertion may depend on a tab or earlier action.
  const count = failedOnly ? steps.reduce((end, s, i) =>
    'state' in s && s.state === 'failed' ? i + 1 : end, 1) : steps.length;
  return steps.slice(0, count)
    .map(({ action, target, expected }) => ({
      action, ...(needsTarget(action) && target?.trim() ? { target: target.trim() } : {}),
      ...(action !== 'window' && expected?.trim() ? { expected: expected.trim() } : {}),
    }));
}
export function validStep({ action, target = '', expected = '' }: DesktopCase) {
  const visible = (s: string) => !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(s);
  return needsTarget(action) === !!target.trim() && (!needsText(action) || !!expected.trim())
    && (action !== 'window' || !expected.trim()) && target.length <= 48 && expected.length <= 80
    && visible(target) && visible(expected);
}
export function goal(step: DesktopCase) {
  return actions[step.action] + (step.target ? ' · ' + step.target : '');
}
export function expectation(step: DesktopCase) {
  if (step.expected) return '显示「' + step.expected + '」';
  switch (step.action) {
    case 'window': return '目标窗口已就绪';
    case 'tab': return '已切换到目标标签';
    case 'expand': return '目标内容已展开';
    case 'scroll': return '页面向下滚动';
    default: return '未指定';
  }
}
export function matches(before: DesktopStep[], now: DesktopStep[], index: number) {
  const same = (s: DesktopCase) => s.action === now[index].action && s.target === now[index].target && s.expected === now[index].expected;
  const candidates = before.filter(same);
  // A failed-only rerun can omit an earlier occurrence of the very same action.
  if (candidates.length !== now.filter(same).length) return undefined;
  return candidates[now.slice(0, index).filter(same).length];
}
export function version(r: {runId?: string}) {
  return r.runId ? '候选版本 ' + r.runId : '当前项目';
}
export function draftText(r: DesktopCheck, i: number) {
  const step = r.steps[i];
  return ['请检查并修复这项桌面验收问题。', version(r) + ' · 第 ' + (i + 1) + ' 步 · ' + goal(step),
    '预期：' + expectation(step), '实际（' + states[step.state] + '）：' + (step.actual || r.message || '未记录')].join('\n');
}
