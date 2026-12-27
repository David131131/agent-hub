import { describe, expect, it } from 'vitest';
import { selectSkills } from '../src/core/leadSkills/index.js';
import { validationScope } from '../src/core/validation915/scope.js';
import { ConfigSchema } from '../src/core/config.js';
import { builtins } from '../src/core/leadSkills/builtins.js';

const defaults = { disabled: [], preference: '' };
describe('local verification planning', () => {
  it('keeps legacy settings undefined and accepts only explicit modes', () => {
    expect(ConfigSchema.parse({}).verification.mode).toBeUndefined();
    expect(ConfigSchema.parse({verification:{mode:'smart'}}).verification.mode).toBe('smart');
    expect(() => ConfigSchema.parse({verification:{mode:'skip'}})).toThrow();
  });
  it.each([
    ['把音乐播放器的收藏按钮改成红色。', 'focused', false],
    ['Update the color of the search icon on the web page.', 'focused', false],
    ['给音乐播放器新增收藏和筛选，记住列表和主题颜色', 'standard', true],
    ['为播放器实现登录界面，支持键盘，修改按钮颜色', 'standard', true],
    ['修复播放器网络异常时偶发的卡顿', 'investigation', true],
    ['Reproduce the intermittent race in checkout', 'investigation', false],
    ['检查服务器权限', 'standard', false],
  ] as const)('scopes %s', (text,scope,offerExtended) => {
    expect(validationScope(text,'smart')).toMatchObject({scope,offerExtended});
  });
  it('retains explicit requests to run multiple trials in all modes', () => {
    for (const text of ['压力测试', '重复运行 20 次', '测量性能', 'run this test twice', 'baseline benchmarks'])
      for (const mode of ['deep','smart','economy','native'] as const)
        expect(validationScope(text,mode).repeatExpected).toBe(true);
  });
  it('picks only relevant skills without expanding one short task into unrelated instructions', () => {
    const q='让 Gemini 和 Codex 开发网页播放器，检查动画卡顿和页面截图。';
    const ids=selectSkills(q,defaults);
    expect(ids).toEqual(expect.arrayContaining(['context-efficiency','progress-detection','verification-ownership','validation-scope','native-validation']));
    expect(ids.map(id=>builtins[id]).join('').length).toBeLessThan(800);
    expect(selectSkills('帮我把播放器的收藏按钮改成红色',defaults)).toContain('validation-scope');
    expect(selectSkills('修改 README 中的文件路径', defaults)).not.toContain('native-validation');
    expect(selectSkills(q,defaults,'native')).not.toContain('efficient-validation');
    expect(selectSkills(q,defaults,'deep',false)).not.toContain('verification-planner');
    expect(selectSkills(q,{...defaults,disabled:['validation-scope']})).not.toContain('validation-scope');
  });
});
