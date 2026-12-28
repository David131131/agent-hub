import { it, expect, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { tempDir } from './helpers.js';
import { validationPlan } from '../src/core/validation915/plan.js';
import { plannedValidation, validationAdvice } from '../src/core/validationAdvice.js';
import { redact, redactText } from '../desktop/electron/runtime/process.js';
import { workPrompt, workReply, followUpTag } from '../desktop/electron/workSessions/workPrompt.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';

const round = (prompt: string, head?: string): WorkRound => ({
  id: 'R',
  taskId: 'work',
  phase: 'pending',
  started: 1,
  message: '',
  head,
  prompt,
  files: ['feature.ts', 'feature.ts'],
  activity: [],
  checks: [],
  verification: 'passed',
  answer: 'internal transcript\nLatest result',
});
it('redacts beyond the old log limit before clipping, drops multiline keys and never splits emoji', () => {
  const first = '文'.repeat(620);
  const raw = [
    first,
    'password=private-value',
    'sk-hidden-value-12345',
    'Authorization: Bearer hidden-value',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'sensitive-body',
    '-----END OPENSSH PRIVATE KEY-----',
    'https://test:password@127.0.0.1/demo?credential=abc',
    '结论',
  ].join('\n');
  const reply = workReply(raw);
  expect(reply.answer).toContain('结论');
  expect(reply.answerTruncated).toBe(false);
  expect(reply.answer).not.toMatch(/hidden-value|private-value|sensitive-body|password@|credential|PRIVATE KEY/);
  expect(redact(raw).length).toBe(600);
  expect(redactText(raw)).toBe(reply.answer);
  expect(workReply('文'.repeat(16000))).toMatchObject({ answerTruncated: false });
  const overflow = workReply('x'.repeat(15999) + '🙂END');
  expect(overflow.answerTruncated).toBe(true);
  expect(overflow.answer).toBe('x'.repeat(15999));
  expect(workReply('x'.repeat(15992) + '\nBearer ' + 'private'.repeat(1000)).answer).not.toContain('priv');
});
it('uses the whole current request, keeps permission rules and does not duplicate prior history on resume', () => {
  const task = round('测试 A\n禁止发布\n验收要求 1');
  const { prompt, tag } = workPrompt(task, [round('DO_NOT_REPLAY', 'a'.repeat(40))], 'private-thread');
  expect(prompt.endsWith(task.prompt)).toBe(true);
  expect(prompt).not.toMatch(/private-thread|DO_NOT_REPLAY|internal transcript|feature.ts/);
  expect(prompt).toContain('不自行发布');
  expect(tag).toMatchObject({ continuation: 'native', contextChars: { summary: 0, attachments: 0 } });
  expect(JSON.stringify(tag)).not.toContain(task.prompt);
});
it('leaves test pacing to the official agent in native mode or when automatic guidance is off', ({ onTestFinished }) => {
  const home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  const request = '复现播放器卡顿。原地连续执行 4 次，保留每轮记录。';
  for (const options of [{enabled: true, mode: 'native'}, {enabled: false, mode: 'smart'}] as const) {
    const v = validationPlan(request, options, { page: true, extended: true }, []);
    for (const image of [true, false]) {
      const text = validationAdvice('gemini', request, { ...v.advice, image });
      const { prompt } = workPrompt(round(request), [], undefined, undefined, undefined, false, {
        planned: !!v.advice.coverage, text,
      });
      expect(prompt.endsWith(request)).toBe(true);
      expect(prompt).not.toMatch(/避免重复同一检查|相关读取尽量合并|证据充分即交付|批跑关联测试/);
      expect(prompt.includes('勿再次生图')).toBe(image);
      expect(prompt).toContain('未验证项');
      expect(prompt).toContain('不自行发布、切换分支或安装依赖');
    }
  }
});
it('keeps the original task and permission boundaries while taking a single set of verification rules', ({ onTestFinished }) => {
  const home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive:true, force:true });
  });
  for (const [request, member, bound] of [
    ['网页电台，支持方向键切台、音量与刷新恢复', 'codex',331],
    ['网页播放器，搜索、收藏筛选、音量与主题，键盘操作', 'codex',331],
    ['实现跨页排序，增加 IPC、前端与主进程测试', 'codex',193],
    ['检查前端工单面板并发与乱序，重复执行 3 次', 'gemini',193],
  ] as const) {
    const page = request.startsWith('网页');
    const v = validationPlan(request, {enabled:true}, {page,extended:page}, []);
    const text = validationAdvice(member,request,{...v.advice,image:page});
    const {prompt,tag} = workPrompt(round(request), [],undefined,undefined,undefined,false,{
      planned:!!v.advice.coverage,text,
    });
    expect(prompt.endsWith(request)).toBe(true);
    expect(prompt).toContain('仅改当前隔离目录');
    expect(prompt).toContain('不自行发布、切换分支或安装依赖');
    expect(prompt).toContain('需用户操作时请求协助');
    expect(prompt).toContain('用户指定的测试、项目必测项');
    expect(prompt).not.toContain('避免重复同一检查');
    expect(prompt.includes('7 种尺寸')).toBe(page);
    expect(prompt.includes('多次复现')).toBe(member==='gemini');
    expect(tag.contextChars?.instructions).toBeLessThanOrEqual(bound);
  }
});

it('uses native Gemini pacing for ordinary smart work without weakening the original task or local checks', ({ onTestFinished }) => {
  const home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  for (const request of [
    '给静态网页增加筛选并测试手机布局',
    '修复多个面板并发返回的竞态，保留原有测试，重复执行 3 次，不联网。',
  ]) {
    const v = validationPlan(request, { enabled: true }, { page: true, extended: true }, []);
    const baseline = workPrompt(round(request), []);
    for (const id of ['gemini', 'gemini@dev'] as const) {
      const advice = plannedValidation(id, request, v.advice);
      expect(advice).toEqual({ planned: false, text: '' });
      const actual = workPrompt(round(request), [], undefined, undefined, undefined, false, advice);
      expect(actual.prompt).toBe(baseline.prompt);
      expect(actual.prompt.endsWith(request)).toBe(true);
      const image = plannedValidation(id, request, { ...v.advice, image: true });
      expect(image.text).toContain('勿再次生图');
      expect(image.text).not.toContain('批查');
      if (v.advice.page) expect(image.text).toContain('7 种尺寸');
      else expect(image.text).not.toContain('7 种尺寸');
      const input = workPrompt(round(request), [], undefined, undefined, undefined, false, image);
      expect(input.prompt).toContain('未验证项');
      expect(input.prompt).toContain('不自行发布、切换分支或安装依赖');
    }
    expect(v.summary).toMatchObject({ mode: 'smart', extended: true });
    expect(v.ownership).toBe(true);
    expect(v.advice.coverage).toContain('Hub');
    expect(plannedValidation('codex', request, v.advice).planned).toBe(true);
  }
});

it('keeps opt-in Gemini verification, repair evidence and explicitly supplied scope', ({ onTestFinished }) => {
  const home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  const request = '核对网页测试';
  const plan = validationPlan(request, {enabled: true}, {page:true}, []);
  for (const scenario of [
    validationPlan(request, {enabled: false}, {page: true}, []),
    validationPlan(request, {enabled: true, browserChecks: false}, {page: true}, []),
    validationPlan(request, {enabled: true}, {}, []),
    validationPlan(request, {enabled: true}, {page: true}, ['verification-ownership']),
    validationPlan(request, {enabled: true}, {page: true}, ['efficient-validation']),
    validationPlan(request, {enabled: true, mode: 'native'}, {page: true}, []),
  ]) {
    const hint = plannedValidation('gemini', request, { ...scenario.advice, image: true });
    expect(hint.text).toContain('勿再次生图');
    expect(hint.text).not.toContain('7 种尺寸');
  }
  const repair = plannedValidation('gemini', request, { ...plan.advice, repair: true });
  expect(repair.text).toContain('先按原条件复现');
  for (const mode of ['economy', 'deep'] as const) {
    const explicit = plannedValidation('gemini', request, { ...plan.advice, mode });
    expect(explicit.text).toContain('批查后汇总异常');
    expect(explicit.text).toContain('用户指定的测试');
  }
  expect(validationAdvice('gemini', request, { ...plan.advice, coverage: '必须检查错误提示' }))
    .toContain('必须检查错误提示');
});

it('does not copy an upstream transcript and avoids a second copy of the generated fork draft', () => {
  const head = 'a'.repeat(40);
  const summary = ['来源版本 ' + head.slice(0, 12), '已改动 ["feature.ts"]', '上轮检查 ["typecheck passed"]'].join(
    '\n',
  );
  const seed = { owner: 'old-session', runId: 'old-run', head, summary };
  const task = round('用户补充内容\n' + summary);
  const { prompt, tag } = workPrompt(task, [round('upstream private text', 'b'.repeat(40))], undefined, seed);
  expect(prompt).not.toMatch(/upstream private text|old-session|old-run|internal transcript/);
  expect(prompt.endsWith(task.prompt)).toBe(true);
  expect(prompt.match(/feature\.ts/g)).toHaveLength(1);
  expect(prompt.match(/typecheck passed/g)).toHaveLength(1);
  expect(tag).toMatchObject({ continuation: 'fresh', handoff: true });
  const peer = workPrompt(round('只写测试'), [], undefined, seed);
  expect(peer.prompt).toContain('typecheck passed');
  expect(peer.prompt).toContain(head.slice(0, 12));
  expect(peer.prompt.endsWith('只写测试')).toBe(true);
});
it('retains only compact distinct prior versions for history reconstruction and does not repeat attachments on assistance', () => {
  const previous = [round('old', 'a'.repeat(40)), round('second', 'b'.repeat(40)), round('second', 'b'.repeat(40))];
  previous[0].answer = 'x'.repeat(8000) + '\nlast-line';
  const result = workPrompt(round('second'), previous, undefined, undefined, 'e'.repeat(40));
  expect(result.prompt).not.toContain('xxxxx');
  expect(result.prompt.match(/second/g)).toHaveLength(1);
  expect(result.prompt.match(/Latest result/g)).toHaveLength(1);
  expect(result.prompt).toContain('last-line');
  expect(result.tag).toMatchObject({ continuation: 'history', contextChars: { attachments: 1 } });
  expect(result.tag.contextChars!.summary!).toBeLessThan(750);
  expect(followUpTag(result.tag, 'id', false)).toMatchObject({
    continuation: 'native',
    contextChars: { attachments: 0, summary: 0, references: 0 },
  });
});

it('retains the original task once and the newest verdict after a same-commit local retry', () => {
  const first = round('add filters', 'a'.repeat(40));
  first.verification = 'failed';
  const retry = { ...round('retry checks', first.head), id:'new', revalidatedFrom:first.id, answer:undefined };
  const {prompt} = workPrompt(round('keep going'), [first,retry]);
  expect(prompt.match(/add filters/g)).toHaveLength(1);
  expect(prompt.match(/Latest result/g)).toHaveLength(1);
  expect(prompt).toContain('"evidence":"passed"');
  expect(prompt).not.toContain('retry checks');
  expect(workPrompt(round('keep going'), [first,retry], 'native').tag.contextChars?.summary).toBe(0);
});

it('measures the Hub request against the 0.9.0 three-round format without changing the current user input',()=>{
  const previous=['a','b','c'].map(id=>({
    ...round('保留查找和清空操作。'.repeat(41),id.repeat(40)),
    id, answer:'检查记录。'.repeat(115)+'\n未验证移动端。',
  }));
  const next=round('请修复空查询的旧测试，保留所有原有断言。');
  // Original work session envelope from main 47dc914, same stored source rows.
  const original=(resume:boolean)=>[
    '按本轮要求在当前隔离工作目录实现变更。保留已有成果，不操作其他工作树、不自行发布、切换分支或安装依赖。说明改动及未验证事项。需要用户操作时请提出协助请求。',
    ...(!resume?['此前已完成轮次的摘要，仅供参考', ...previous.map(r=>JSON.stringify({
      request:r.prompt.slice(0,1000), answer:r.answer.slice(0,1000), files:r.files.slice(0,12),
    }))]:[]),
    '本轮要求',next.prompt,
  ].join('\n');
  for(const resume of [false,true]){
    const result=workPrompt(next,previous,resume?'thread':undefined);
    expect(result.prompt.endsWith(next.prompt)).toBe(true);
    if(resume) expect(result.tag.contextChars?.summary).toBe(0);
    else {
      expect(result.prompt.length).toBeLessThan(original(false).length/2);
      expect(result.prompt).toContain('未验证移动端。');
      expect(result.prompt).toContain(previous[0].prompt);
    }
    if(process.env.AGENT_HUB_MEASURE_PROMPTS)
      console.log(resume?'native':'history',original(resume).length,'=>',result.prompt.length);
  }
});

it('keeps bounded CSS and text edits free of a full browser or media checklist', ({ onTestFinished }) => {
  const home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  const requests = [
    '仅把页面上的 h1 文案改为“北岸”。',
    '只将网页简介中的“河港班次”改为“今日班次”。请执行 npm test。',
    '只改 style.css 里的 --accent 为 #235c54，保留其余样式。',
    '只改播放器收藏按钮的颜色，保留功能。',
    'Change only the web page title from "Calendar" to "Schedule".',
    '把网页标题改成和页面主标题相同，不要修改 h1。',
    'Update the color of the search icon on the web page.',
    'Only change the --notice color variable in site.css to #efc.',
  ];
  for (const text of requests) for (const mode of ['smart', 'economy'] as const) {
    const plan = validationPlan(text, { enabled: true, mode }, { page: true }, []);
    expect(plan.summary.scope, text).toBe('focused');
    expect(plan.ownership).toBe(true);
    expect(plan.advice.page).toBe(true);
    for (const member of ['codex', 'claude', 'dsh'] as const) {
      const hint = plannedValidation(member, text, plan.advice);
      expect(hint.text).toContain('Hub');
      expect(hint.text).toContain('用户指定的测试、项目必测项与故障复现');
      expect(hint.text).toContain('未验');
      expect(hint.text).not.toMatch(/播放切换|7 种尺寸|脚本串联|逐步截图|听感|美感/);
      expect(hint.text.length).toBeLessThanOrEqual(65);
      const { prompt } = workPrompt(round(text), [], undefined, undefined, undefined, false, hint);
      expect(prompt.endsWith(text)).toBe(true);
      expect(prompt).toContain('按授权和项目规则');
      expect(prompt).toContain('不自行发布、切换分支或安装依赖');
    }
  }
});

it('keeps full guidance for functional work, extended checks, explicit probes and reproductions', () => {
  const guidance = (q: string, mode: 'deep' | 'smart' | 'economy' = 'smart', extended = false) =>
    validationPlan(q, { enabled: true, mode }, { page: true, extended }, []);
  for (const q of [
    '修改网页标题，新增搜索和排序逻辑并测试。',
    'Only change the API returning the web page title.',
    '只改播放器网页标题的点击逻辑。',
    '仅修改页面标题并调用 validate_page。',
    '只改网页按钮颜色，完成后用 validate_page 检查。',
    '只改静态网站的标题，但请验证三次。',
    '网页更改颜色后会偶发搜索失败，复现并排查。',
    '只改网页标题，同时修复搜索框不能清空的问题。',
    '只把网页标题改成工单，支持按快捷键弹出搜索框。',
    '只改网页标题，还要让清空按钮可以取消搜索。',
    '网页按钮换颜色，还要验证搜索和筛选交互。',
    'Only change the web page title and handle keyboard input.',
    'Change the color of the web page and test search with the keyboard.',
  ]) {
    expect(guidance(q).summary.scope, q).not.toBe('focused');
    expect(guidance(q).advice.coverage, q).toContain('7 种尺寸');
  }
  // A page in a document need not be a website.
  const ambiguous = guidance('Only change the page title and handle keyboard input.');
  expect(ambiguous.summary.scope).toBe('standard');
  expect(ambiguous.advice.coverage).not.toContain('7 种尺寸');
  const text = '只改音乐播放器按钮颜色。';
  expect(guidance(text, 'deep').advice.coverage).toContain('7 种尺寸');
  expect(guidance(text, 'smart', true).advice.coverage).toContain('7 种尺寸');
  expect(guidance('网页播放器，搜索、收藏与切歌。', 'economy').advice.coverage).toContain('7 种尺寸');
  expect(validationPlan(text, { enabled: false }, { page: true }, []).advice.coverage).toBe('');
  expect(validationPlan(text, { enabled: true, mode: 'native' }, { page: true }, []).advice.coverage).toBe('');
  expect(validationPlan(text, { enabled: true }, { page: true }, ['verification-ownership']).advice.coverage).not.toContain('Hub');
});
