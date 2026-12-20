import { describe, expect, it } from 'vitest';
import { createBrowserRepairGuard, safeBrowserDetail } from '../src/core/browserRepair.js';
import type { Check } from '../src/core/verification.js';

const failure = (detail: string, name = '网页 · 移动端'): Check => ({ name, detail, state: 'failed' });

describe('browser repair limits', () => {
  it('honours disabled and economy mode, and never grants more than two attempts', () => {
    const failed = [failure('页面为空')];
    for (const limit of [0, -1, 0.5, Infinity, NaN]) expect(createBrowserRepairGuard(limit)(failed, 0)).toBeTruthy();
    const once = createBrowserRepairGuard(1);
    expect(once(failed, 0)).toBeUndefined();
    expect(once([failure('图片损坏')], 1)).toBeTruthy();
    const capped = createBrowserRepairGuard(5);
    expect(capped(failed, 0)).toBeUndefined();
    expect(capped([failure('横向溢出')], 1)).toBeUndefined();
    expect(capped([failure('图片损坏')], 2)).toBeTruthy();
    expect(createBrowserRepairGuard(2)(failed, 2)).toBeTruthy();
    for (const round of [-1, NaN, 0.5]) expect(createBrowserRepairGuard(2)(failed, round)).toBeTruthy();
  });

  it('does not limit or count the ordinary verification loop', () => {
    const guard = createBrowserRepairGuard(1);
    expect(guard([], 4)).toBeUndefined();
    expect(guard([{ name: '无需复测', state: 'skipped' }], 0)).toBeUndefined();
    expect(guard([failure('损坏的图片')], 0)).toBeUndefined();
  });

  it('recognises a repeated error in a different order even with unrelated changes', () => {
    const guard = createBrowserRepairGuard(2);
    const first = failure(
      '2026-12-19T01:02:03.348Z http://127.0.0.1:32301/icon?v=a HTTP 404 in 97 ms ' +
        'at /private/var/folders/AA/random/app.js:42:9 id=33058262-6ac5-403b-ba20-e4c5650b5df7',
    );
    const second = failure(
      '2026-12-20T11:12:13.001Z http://127.0.0.1:55667/icon?v=b HTTP 404 in 112 ms ' +
        'at /tmp/build/zx/app.js:9:3 id=fffa5234-94b2-4780-b6ed-e367d6279a4b',
    );
    expect(guard([first, failure('缺少标题')], 0)).toBeUndefined();
    expect(guard([failure('不同问题'), second], 1)).toMatch(/重复|再次/);
    expect(createBrowserRepairGuard(2)([second], 0)).toBeUndefined();
  });

  it.each([
    ['localhost:54321 · 20:11:43 · 842ms', 'localhost:40217 · 10:40:53 · 931ms'],
    ['port 1234 报错，耗时 34 毫秒', 'port 5567 报错，耗时 150 毫秒'],
    ['C:\\Users\\Me\\Temp\\run-1\\x.js failed', 'D:\\Temp\\run-2\\x.js failed'],
    ['hub-preview://app/abc failed', 'hub-preview://demo/abc failed'],
    ['[1700000000123] icon unavailable', '[1766600010532] icon unavailable'],
  ])('ignores volatile diagnostics %s', (a, b) => {
    const guard = createBrowserRepairGuard(2);
    expect(guard([failure(a)], 0)).toBeUndefined();
    expect(guard([failure(b)], 1)).toMatch(/重复|再次/);
  });

  it('keeps independently actionable failures distinct', () => {
    for (const next of [failure('HTTP 500'), failure('HTTP 404', '网页 · 桌面端')]) {
      const guard = createBrowserRepairGuard(2);
      expect(guard([failure('HTTP 404')], 0)).toBeUndefined();
      expect(guard([next], 1)).toBeUndefined();
    }
  });

  it.each([
    '本项目今日调用预算不足（上限 1 次，剩余 0 次）。', '预算已用完', '剩余额度不足', 'HTTP 429', 'insufficient_quota',
    'budget exceeded', 'quota exhausted', 'BudgetExceeded', 'status code 429',
  ])('stops for usage blockers %s', (message) => {
    expect(createBrowserRepairGuard(2)([failure(message)], 0)).toMatch(/预算|额度/);
  });

  it.each([
    '需要协助登录', '等待人工操作', '请用户确认付款', '包含敏感信息', '请授权', '权限不足', '登录后提交真实数据',
    'HTTP 401', '403 Forbidden', 'sign-in required', 'payment required', 'manual review', 'permission denied',
    '验证码', 'CAPTCHA', 'http://127.0.0.1:3215/login', '需要用户确认', '请手动操作', 'AGENT_HUB_REQUEST {"kind":"input"}', '已取消', '验收超时',
  ])('blocks manual work or sensitive operations in check names and details %s', (message) => {
    for (const row of [failure(message), failure('页面为空', message)]) {
      const reason = createBrowserRepairGuard(2)([failure('可修复的普通问题'), row], 0);
      expect(reason).toBeTruthy();
    }
  });
});

describe('browser evidence retained for reports and repairs', () => {
  it.each([
    'Authorization: Bearer doNotShow', 'token = doNotShow', '验证码：doNotShow', 'Set-Cookie: sid=doNotShow; Path=/',
    '{"api_key":"doNotShow"}', 'clientSecret=doNotShow', 'password: "doNotShow more"', 'bearer doNotShow',
    'sk-proj-doNotShow', 'ghp_doNotShow', '-----BEGIN PRIVATE KEY-----\ndoNotShow\n-----END PRIVATE KEY-----',
    'eyJdoNotShow.payload.signature', 'http://user:doNotShow@host/path', 'pass\u200bword＝doNotShow',
  ])('does not echo credentials %s', (raw) => {
    const clean = safeBrowserDetail(raw);
    expect(clean).not.toContain('doNotShow');
    expect(createBrowserRepairGuard(2)([failure(raw)], 0)).toBeTruthy();
    expect(createBrowserRepairGuard(2)([failure(clean)], 0)).toBeTruthy();
  });

  it('removes escapes, bidi controls, emails, URLs, queries and local paths from tool output', () => {
    const text = safeBrowserDetail(
      '\x1b[31mHTTP 404\x1b[0m \u202ebroken\n/tmp/doNotShow/file.js /api?id=doNotShow ' +
        'file:///Users/doNotShow/test.ts C:\\Users\\doNotShow\\d aa-doNotShow@example.com https://site/doNotShow?a=b',
    );
    expect(text).not.toMatch(/doNotShow|\x1b|\u202e|\n/);
    expect(text).toContain('HTTP 404');
    expect(text).toContain('broken');
    expect(safeBrowserDetail(text)).toBe(text);
  });

  it('bounds input, marks truncation and never silently strips a blocker', () => {
    const text = safeBrowserDetail('标题'.repeat(1000) + ' 登录');
    expect(text.length).toBeLessThanOrEqual(600);
    expect(createBrowserRepairGuard(2)([failure(text)], 0)).toBeTruthy();
    expect(safeBrowserDetail('X'.repeat(9000)).length).toBeLessThanOrEqual(600);
    expect(safeBrowserDetail('首页未显示表格')).toBe('首页未显示表格');
  });
});
