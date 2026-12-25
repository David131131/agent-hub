import { tr } from '../../i18n/index.js';
import type { CheckPhase } from '../../shared/checks.js';
import type { DesktopAction, DesktopCase, DesktopCheck, DesktopStep } from '../../shared/desktopChecks.js';
import { DESKTOP_TEST_WORD } from '../../shared/desktopChecks.js';

export const actions: Record<DesktopAction, string> = {
  get window() { return tr("检查窗口"); }, get tab() { return tr("切换标签"); }, get expand() { return tr("展开内容"); }, get scroll() { return tr("向下滚动"); },
  search: '搜索「' + DESKTOP_TEST_WORD + '」', get assert() { return tr("检查文字"); },
};
export const phases: Record<CheckPhase, string> = {
  get confirming() { return tr("等待授权"); }, get running() { return tr("正在验收"); }, get paused() { return tr("已暂停"); }, get manual() { return tr("等待你操作"); },
  get stopped() { return tr("已停止"); }, get passed() { return tr("检查通过"); }, get failed() { return tr("验收失败"); }, get incomplete() { return tr("未完整验证"); },
};
export const states = {
  get pending() { return tr("未验证"); }, get running() { return tr("检查中"); }, get passed() { return tr("通过"); }, get failed() { return tr("失败"); }, get skipped() { return tr("已跳过"); }, get attention() { return tr("需确认"); },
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
  if (step.expected) return tr("显示「") + step.expected + '」';
  switch (step.action) {
    case 'window': return tr("目标窗口已就绪");
    case 'tab': return tr("已切换到目标标签");
    case 'expand': return tr("目标内容已展开");
    case 'scroll': return tr("页面向下滚动");
    default: return tr("未指定");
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
  return r.runId ? tr("候选版本 ") + r.runId : tr("当前项目");
}
export function draftText(r: DesktopCheck, i: number) {
  const step = r.steps[i];
  return [tr("请检查并修复这项桌面验收问题。"), version(r) + tr(" · 第 ") + (i + 1) + tr(" 步 · ") + goal(step),
    tr("预期：") + expectation(step), tr("实际（") + states[step.state] + '）：' + (step.actual || r.message || tr("未记录"))].join('\n');
}
