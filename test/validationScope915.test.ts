import { describe, expect, it } from 'vitest';
import { selectSkills } from '../src/core/leadSkills/index.js';
import { validationPlan } from '../src/core/validation915/plan.js';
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
    for (const text of ['压力测试', '重复运行 20 次', '测量性能', 'run this test twice', 'baseline benchmarks',
      '请把 npm test 运行 6 次，保留每次结果。','把测试多跑十遍', '请执行三轮完整验收','复验脚本２０次',
      '连续验证 10 轮', '完成多个冗余读写测试，共 12 轮', '请跑两轮', '循环测两次', 'run the same suite 10 times and log each result',
      'run tests three times','do 11 iterations of the test', 'run six consecutive checks', 'run it thrice', 'repeat × 12'])
      for (const mode of ['deep','smart','economy','native'] as const)
        expect(validationScope(text,mode).repeatExpected).toBe(true);
  });
  it('keeps the monitor passive for user-requested repeated work', () => {
    for (const text of ['执行六次', '请把 npm test 运行 6 次，保留每次结果。','run the same suite 10 times and log each result'])
      expect(validationPlan(text,{enabled:true},{},[]).observe,text).toBe(false);
    for (const text of ['测试 6 个页面','第一次测试通过','一个一次性设置','show 10 items','run the first test once', 'the title is 12px'])
      expect(validationPlan(text,{enabled:true},{},[]).observe,text).toBe(true);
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
