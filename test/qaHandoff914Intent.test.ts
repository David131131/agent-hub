import { expect, it } from 'vitest';
import { followUpPlan } from '../desktop/electron/imageHandoff.js';

it.each([
  '先别让 Codex 开发网站',
  '暂不安排 Codex 实现网页',
  'Codex 仅作只读评估，不准开发网站',
  '不要由 Codex 开发网站',
  '开发团队稍后再议，Codex 只做评审',
])('does not synthesize a developer for an excluded role: %s', suffix => {
  expect(followUpPlan('先让 Gemini 生成一张横幅插画，然后' + suffix + '。', ['gemini', 'codex'])).toBeNull();
});

it('retains the explicitly selected developer and literal constraints', () => {
  const text = '先让 Gemini 生成一张横幅插画，然后交给 Codex 开发网站，保留现有目录。';
  expect(followUpPlan(text, ['gemini','codex'])?.tasks).toMatchObject([{agent:'codex',instructions:text}]);
});
