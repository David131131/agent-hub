import { expect, it } from 'vitest';
import { sessionTitle } from '../desktop/src/shared/sessionTitle.js';

it('keeps the complete request instead of the start of the next file path', () => {
  const prompt = '为 Agent Hub 原生工作会话实现本次验收与复验的对照。只新增 desktop/src/shared/recheckComparison.ts 与回归';
  expect(sessionTitle(prompt)).toBe('为 Agent Hub 原生工作会话实现本次验收与复验的对照。');
});

it('normalizes only the first nonempty line and keeps short requests intact', () => {
  expect(sessionTitle(' \r\n\t\n  检查\t Agent   Hub。保留 v1.2！  \r\n文件内容')).toBe('检查 Agent Hub。保留 v1.2！');
  expect(sessionTitle(' \n\t ')).toBe('');
  expect(sessionTitle('修复🚀', 4)).toBe('修复🚀');
});

it('uses a default budget of 45 including the ellipsis', () => {
  expect(sessionTitle('🚀'.repeat(23))).toBe('🚀'.repeat(22) + '…');
});

it.each<[string, number, string]>([
  ['修复标题。然后补回归测试', 5, '修复标题。'],
  ['调整会话标题，避免截断过长的文件路径', 12, '调整会话标题…'],
  ['Review pending changes before release', 19, 'Review pending…'],
  ['修改 desktop/src/shared/recheckComparison.ts 并补测试', 26, '修改 recheckComparison.ts'],
  ['修复 C:\\projects\\agent-hub\\src\\title.ts 并检查', 16, '修复 title.ts'],
  ['检查 `desktop/src/My Views/title.ts` 的渲染', 23, '检查 title.ts'],
  ['检查 recheckComparison.test.ts 的结果', 14, '检查…'],
  ['desktop/src/shared/recheckComparison.ts', 8, '…'],
  ['更新标题', 1, '…'],
  ['更新标题', 0, ''],
  ['更新标题', -1, ''],
])('shortens %s within %i UTF-16 code units', (prompt, limit, expected) => {
  const title = sessionTitle(prompt, limit);
  expect(title).toBe(expected);
  expect(title.length).toBeLessThanOrEqual(Math.max(0, limit));
});

it.each(['🚀', '👩🏽‍💻', '🇨🇳', '👨‍👩‍👧‍👦'])('keeps %s whole and counts the ellipsis', (emoji) => {
  const prompt = '处理' + emoji + '后续方案';
  const complete = '处理' + emoji + '…';
  for (let limit = 3; limit < complete.length; limit++) {
    expect(sessionTitle(prompt, limit)).toBe('处理…');
  }
  expect(sessionTitle(prompt, complete.length)).toBe(complete);
});
