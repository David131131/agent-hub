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
  it('batches uncovered behavior and suggests stopping only after required evidence', () => {
    const goal = '离线音乐播放器，支持音量、键盘和恢复';
    const check = (q: string, mode: 'smart' | 'deep' | 'native' | 'economy', allowed = true) =>
      validationPlan(q, { enabled:true, mode }, { page:allowed, extended:allowed }, []).advice.coverage;
    for (const mode of ['smart','economy'] as const) {
      expect(check(goal,mode)).toMatch(/集中验证.*缺口/);
      expect(check(goal,mode)).toContain('必测项完成且证据充分即交付');
      expect(check(goal,mode)).toContain('逐步截图');
      expect(check(goal,mode,false)).not.toMatch(/离线批查|抽查音量|双主题/);
    }
    expect(check(goal,'smart')).toContain('抽查音量');
    expect(check(goal,'economy')).not.toContain('抽查音量');
    expect(check(goal,'native')).toBe('');
    for (const instructions of [check(goal,'deep'),check(goal+'，重复运行 3 次','smart'),
      check('Reproduce the race twice','economy'),check('性能测量','smart')])
      expect(instructions).not.toMatch(/即交付|逐步截图/);
    expect(validationPlan(goal,{enabled:true},{page:true},['efficient-validation']).advice.coverage).toBe('');
    expect(validationPlan(goal,{enabled:false},{page:true},[]).advice.coverage).toBe('');
  });
  it('does not ask desktop or IPC developers to check an unrelated static site', () => {
    for (const request of ['前端每次刷新通过 IPC 查询，检查并发与乱序', '给桌面页面增加跨页排序，补前端测试', 'Add a filter to the Electron page and test the IPC bridge']) {
      const hints = validationPlan(request,{enabled:true},{},[]).advice.coverage;
      expect(hints).toContain('Hub');
      expect(hints).not.toMatch(/package\.json|经典脚本|静态页|截图|7 种尺寸/);
    }
    const html = validationPlan('实现静态 index.html 页面和键盘操作',{enabled:true},{},[]).advice.coverage;
    expect(html).toContain('package.json');
    expect(html).not.toContain('7 种尺寸');
  });
  it('distinguishes optional app probes from the user’s required key bindings', () => {
    const plan = (text:string, extended=true) => validationPlan(text,{enabled:true},{page:true,extended},[]).advice.coverage;
    const radio = plan('网页电台支持音量与键盘左右键切台');
    expect(radio).toContain('可识别时抽查音量。');
    expect(radio).not.toMatch(/收藏|键盘|方向键|搜索|筛选|标签/);
    const record = '网页播放器，搜索、收藏筛选、音量、上下方向键和主题切换';
    expect(plan(record)).toContain('可识别时抽查音量、搜索、收藏和筛选、主题、方向键调音量。');
    expect(plan(record,false)).not.toMatch(/音量|收藏|方向键|搜索/);
    expect(plan('Filter the movie list on a web page')).not.toContain('收藏');
    expect(plan('Volume and keyboard for a radio')).toContain('抽查音量。');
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
