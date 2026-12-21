import { z } from 'zod';
import { DESKTOP_TEST_WORD, type DesktopCase } from '../../src/shared/desktopChecks.js';

const label = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s === s.trim() && !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(s));

const item = z
  .object({
    action: z.enum(['window', 'tab', 'expand', 'scroll', 'search', 'assert']),
    target: label(48).optional(),
    expected: label(80).optional(),
  })
  .strict()
  .refine(
    ({ action, target, expected }) =>
      (action === 'tab' || action === 'expand') === !!target &&
      (!['search', 'assert'].includes(action) || !!expected) &&
      (action !== 'window' || !expected),
  );

export const desktopPlan = z
  .array(item)
  .min(1)
  .max(8)
  .refine((steps) => steps.every((s, i) => (s.action === 'window') === (i === 0)));

export function describeStep(step: DesktopCase): string {
  const action = {
    window: '检查独立应用窗口是否可见并有内容',
    tab: '切换页签「' + step.target + '」',
    expand: '展开「' + step.target + '」',
    scroll: '向下滚动',
    search: '在空搜索框输入「' + DESKTOP_TEST_WORD + '」',
    assert: '检查可见内容',
  }[step.action];
  return step.expected ? action + '，应看到「' + step.expected + '」' : action;
}
