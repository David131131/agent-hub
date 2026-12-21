import type { DesktopResult } from '../desktopChecks/contract.js';
import type { DesktopCase } from '../../src/shared/desktopChecks.js';

// A process may write arbitrary bytes. Only translate these fixed codes
// to user-visible text. Never use its text or exception as a report.
const errors = {
  private: '页面可能含有敏感信息或高风险操作，请手动检查。',
  blocked: '窗口、页面或控件暂时不可安全操作，请手动检查。',
  unknown: '没有找到唯一、可见且可识别的目标。',
  ambiguous: '搜索框已有内容或已显示预期结果，无法确认搜索是否生效。',
  missing: '未看到预期的结果文字。',
  unchanged: '目标状态没有按预期变化。',
  blank: '没有检测到可见的页面文字，可能仍在加载或出现白屏。',
};
const success: Record<DesktopCase['action'], string> = {
  window: '已确认本次启动的窗口中有可见内容。',
  tab: '已核对页签选中状态。',
  expand: '已核对展开状态。',
  search: '已核对测试搜索词和可见结果。',
  scroll: '已核对页面滚动位置。',
  assert: '已看到预期文字。',
};
export type Outcome = 'ok' | 'sent' | keyof typeof errors;
export function result(step: DesktopCase, value: unknown, verifyOnly: boolean): DesktopResult {
  if (value === 'ok') return { state: 'passed', actual: success[step.action] };
  if (typeof value !== 'string' || !Object.hasOwn(errors, value)) throw Error('窗口没有返回有效的检查结果。');
  const actual = errors[value as keyof typeof errors];
  if (value === 'private' || value === 'blocked') return { state: 'manual', actual };
  if (verifyOnly || value === 'unknown' || value === 'ambiguous') return { state: 'unsupported', actual };
  return { state: 'failed', actual };
}
export function validStep(step: DesktopCase) {
  if (!step || typeof step.action !== 'string' || !Object.hasOwn(success, step.action)) return false;
  const valid = (s: unknown, max: number) =>
    typeof s === 'string' &&
    s.trim() === s &&
    s.length > 0 &&
    s.length <= max &&
    !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(s);
  if (step.action === 'window' && step.expected !== undefined) return false;
  const needsTarget = step.action === 'tab' || step.action === 'expand';
  if (needsTarget ? !valid(step.target, 48) : step.target !== undefined) return false;
  return step.expected !== undefined ? valid(step.expected, 80) : !['search', 'assert'].includes(step.action);
}
