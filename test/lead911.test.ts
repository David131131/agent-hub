import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';
import { schedule, writeTargets } from '../src/core/scheduling.js';
import { selectSkills, skillSettings } from '../src/core/leadSkills/index.js';
import { Hub } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { joinCheckFor } from '../desktop/electron/strategyShape.js';
import { selectStrategy } from '../desktop/src/components/strategy/model.js';
import { LeadCoordinator, bindTasks } from '../desktop/electron/coordination.js';
import { decideRoute, localPlan } from '../desktop/electron/leadRouting.js';
import { meterTurn } from '../src/core/usageStore.js';
import { usageSummary } from '../desktop/src/components/leadRouting/usage.js';
import { goalUsage, goalTotals, strategyFor } from '../desktop/electron/strategy.js';
import { GoalActivity } from '../desktop/electron/goals/notice.js';
import { initialChoice, problem } from '../desktop/src/components/coordination/model.js';
import type { Plan, PlannedTask } from '../src/core/types.js';
import type { CoordinationSetup, CoordinationRecord } from '../desktop/src/shared/coordination.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import type { UsageRecord } from '../src/core/usage.js';

let home: string;
beforeEach(()=>{ home=tempDir();vi.stubEnv('AGENT_HUB_HOME',home); });
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
function task(instructions: string,id='a'): PlannedTask {
  return {id,title:id,type:'backend',instructions,dependsOn:[],acceptance:'通过测试'};
}
function setup(plan:Plan) {
  const members=['codex','gemini'] as const;
  const waves=schedule(plan).waves;
  return {
    members: members.map(id=>({id,label:id,engine:'native',resume:'native',fingerprint:id.repeat(12)})),
    sessions:[],reasons:{}, base:'a'.repeat(40),projectKey:'k',revision:'r',
    suggested:{tasks:plan.tasks.map((t,i)=>({taskId:t.id,member:members[i%2],title:t.title})),
      combine:plan.tasks.length===2,afterFirst:waves.length>1,minutes:30,callLimit:6},
    forcedSequence:waves.length>1?'linked':undefined,
  } as unknown as CoordinationSetup;
}
const split:Plan={goal:'实现按文档约定的预约功能',summary:'先后端与界面可同时完成，再做整体检查。',tasks:[
  task('只修改 server/booking.mjs，新建 server/booking.test.mjs。按 README.md 实现 createDesk()。'),
  {...task('只修改 web/view.mjs，新建 web/view.test.mjs。按 README.md 实现 render()，处理网络失败。','b'),type:'frontend'},
  {...task('不修改任何文件。检查原有 app.mjs 的连接方式，运行 npm test，核对两端新增测试。','c'),
    type:'testing',title:'验证原应用接通与全量测试',dependsOn:['a','b'],acceptance:'预约和展示实际接通。'},
]};
// The installed build received these two owners explicitly from the Lead.
function namedPair(includeCheck=false):Plan {
  const plan=structuredClone(split);
  if(!includeCheck)plan.tasks.pop();
  plan.tasks[0].agent='codex';
  plan.tasks[1].agent='gemini';
  return plan;
}

it.each([false,true])('recommends parallel work for the exact pair in the Lead plan, joint check %s',join=>{
  const plan=namedPair(join);
  const s=setup(plan);
  s.joinCheck=joinCheckFor(plan,'');
  const request='后端只改 server/booking.mjs，前端只改 web/view.mjs。两端按已固定的接口独立完成，最后通过原有 app.mjs 接通。';
  s.strategy=strategyFor(plan,s,['codex','gemini'],['team'],request);
  expect(s.strategy).toMatchObject({recommended:'parallel',reason:'independent'});
  const choice=initialChoice(s,plan);
  expect(choice).toMatchObject({strategy:'parallel',afterFirst:false,combine:true});
  expect(problem(plan,s,choice)).toBeUndefined();
  expect(bindTasks(plan,s,choice).map(t=>[t.taskId,t.member])).toEqual([['a','codex'],['b','gemini']]);
});

it('keeps assignment locks when the Lead pair cannot safely run unchanged',()=>{
  const plan=namedPair();
  const source=(p:Plan,s=setup(p),request='')=>strategyFor(p,s,['codex','gemini'],[],request)?.recommended;
  for(const request of ['按阶段确认','请按顺序执行这两个任务','不要并行开发','请串行处理','Run both tasks sequentially.', 'Work on these tasks one at a time.', '额外请第三人独立验收','完成后请另一位同事独立复核。'])expect(source(plan,setup(plan),request)).toBe('manual');
  expect(strategyFor(plan,setup(plan),['codex','gemini'],[],'',true)?.recommended).toBe('manual');
  const unavailable=setup(plan);
  unavailable.members[0].blocked='暂停';
  expect(source(plan,unavailable)).toBe('manual');
  const reassigned=setup(plan);
  reassigned.suggested.tasks[0].member='gemini';
  reassigned.suggested.tasks[1].member='codex';
  expect(source(plan,reassigned)).toBe('manual');
  const linked=namedPair();
  linked.tasks[1].dependsOn=['a'];
  expect(source(linked)).toBe('manual');
  const conflict=namedPair();
  conflict.tasks[1].instructions+='修改 server/booking.mjs。';
  expect(source(conflict)).toBe('manual');
  const noPaths=namedPair();
  noPaths.tasks[1].instructions='更新界面。';
  expect(source(noPaths)).toBe('manual');
  expect(source(namedPair(true))).toBe('manual');
});

it('keeps a shared reference out of both write sets, preserving the final barrier',()=>{
  expect([...writeTargets(split.tasks[0])]).toEqual(['server/booking.mjs','server/booking.test.mjs']);
  expect(schedule(split).waves.map(w=>w.map(t=>t.id))).toEqual([['a','b'],['c']]);
});
it.each([
  '参考 README.md 并修改 app.mjs。','更改 app.mjs中的费率。', '修改 app.mjs 但不要改 README.md。', '只改 app.mjs。',
  'Read README.md and edit app.mjs without changing other.md.',
  '根据 README.md 新建 app.mjs，不能修改 index.ts。',
  '新增 app.mjs、检查 helper.js，不得修改 package.json。',
  '仅改 ./app.mjs，读取 README.md。',
  'Edit app.mjs but do not edit README.md.',
])('retains the write amidst read-only clauses — %s',text=>{
  expect([...writeTargets(task(text))]).toEqual(['app.mjs']);
  const result=schedule({...split,tasks:[task(text),task('更新 APP.mjs','b')]});
  expect(result.waves).toHaveLength(2);
});
it.each(['只修改 src/中和.ts 以适配 api/shared.ts。','Update src/中和.ts to match api/shared.ts.','Follow api/shared.ts, edit src/中和.ts.'])('keeps common interface references read-only: %s',text=>{
  expect([...writeTargets(task(text))]).toEqual(['src/中和.ts']);
});
it('recognizes actions inside Chinese file names and keeps required documentation read-only',()=>{
  const edits=task('实现 README.md 的全部要求，修改 src/新增事项.ts 和 docs/更新说明.md，编辑 “检查.ts”。');
  expect([...writeTargets(edits)]).toEqual(['src/新增事项.ts','docs/更新说明.md','检查.ts']);
  expect(schedule({...split,tasks:[edits,task('写入 docs/更新说明.md。','b')]}).waves).toHaveLength(2);
  expect([...writeTargets(task('在 src/只读/编辑.ts 中添加功能并更新 README.md。'))])
    .toEqual(['src/只读/编辑.ts','README.md']);
});
it('separates assigned values and conditions in implementation notes from writes to a shared file',()=>{
  const paths=writeTargets(task('修改 price.ts，更新 rate = order.discount，若 item.available 则更新 total.ts，对仍 item.active 的订单删除标志。'));
  expect([...paths]).toEqual(['price.ts','total.ts']);
});
it.each(['和','与','及'])('recognizes shared paths separated by %s without spaces',connector=>{
  const tasks=['a','b'].map(id=>task('修改'+id+'.ts'+connector+'common/spec.ts。',id));
  expect(schedule({...split,tasks}).waves).toHaveLength(2);
});
it('preserves specifically requested testing roles before routing, merging or reducing final tasks',()=>{
  const base={mode:'smart' as const,preferred:'codex' as const,first:true,hasReadme:true,
    workers:['codex','gemini'] as ('codex'|'gemini')[],enabled:['codex','gemini'] as ('codex'|'gemini')[]};
  const text='修改 calc/tax.ts，由 Gemini 独立测试。';
  expect(decideRoute({...base,text}).level).toBe('deep');
  expect(selectSkills(text,skillSettings())).toContain('team');
  for(const text of ['修改 calc/tax.ts，请补充金额为零的回归测试，运行 npm test。','修改 calc/tax.ts。不得联网，新增三条回归并运行 npm test。']){
    const route=decideRoute({...base,text});
    expect(route.level).toBe('local');
    expect(localPlan(route).tasks[0].acceptance).toContain('npm test');
  }
  for(const request of ['请第三位成员单独验收。','两项分别完成后，最后由 Claude 负责验收。','请实现计价，然后由另一名成员独立测试。']){
    const s=setup(split);
    expect(joinCheckFor(split,request)).toBeUndefined();
    expect(strategyFor(split,s,[],[],request)?.recommended).toBe('manual');
  }
  const one={...split,tasks:[task('修改 calc/tax.ts。')]};
  for(const request of ['完成后请另一位同事独立复核。','Ask another agent for an independent code review.']){
    expect(strategyFor(one,setup(one),[],[],request)?.recommended).toBe('review');
  }
  expect(strategyFor(one,setup(one),[],[],'由 Gemini 独立测试。完成后请另一人独立复核。')?.recommended).toBe('manual');
  const c=structuredClone(split);
  c.tasks[2].acceptance='必须新增 qa/recheck.test.ts 并通过该用例。';
  expect(joinCheckFor(c,'')).toBeUndefined();
});
it('assigns team guidance to fixed-contract work without treating a specified error state as a failure',()=>{
  const s=selectSkills('前端独立处理提交、冲突和网络失败。后端实现预约，不需等待对方，最后接通。补测试。',skillSettings());
  expect(s).toContain('team');
  expect(s).not.toContain('recovery');
  expect(selectSkills('刚才执行失败，提示权限不足。',skillSettings())).toContain('recovery');
});
it('treats supporting tests and usage notes as part of one implementation unless staged work is requested',()=>{
  const plan:Plan={...split,tasks:[
    task('实现完整功能，修改 stock.mjs。'),
    {...task('新建 stock.test.js。','b'),type:'testing',dependsOn:['a']},
    {...task('补充 README.md 使用示例。','c'),type:'writing',dependsOn:['a']},
  ]};
  const s=setup(plan);
  expect(strategyFor(plan,s,[],[],'按 README.md 实现全部要求并补测试和用法')?.recommended).toBe('solo');
  expect(strategyFor(plan,s,[],[],'请按阶段开发')?.recommended).toBe('continue');
  expect(strategyFor(plan,s,['codex','gemini'])?.recommended).toBe('manual');
});
it('shows exact acceptance text in a local plan without duplicating it in the authorized prompt',()=>{
  const request='修复 src/coupons.mjs 的边界。保留接口，补两项回归并运行 npm test。不要改已有测试。';
  const plan=localPlan({level:'local',reason:'edit',member:'codex',request});
  const s=setup(plan);
  s.strategy=strategyFor(plan,s);
  const c=initialChoice(s,plan);
  expect(problem(plan,s,c)).toBeUndefined();
  expect(plan.tasks[0].acceptance).toContain('补两项回归并运行 npm test');
  const prompt=bindTasks(plan,s,c)[0].prompt;
  expect(prompt).toContain(request);
  expect(prompt.match(/npm test/g)).toHaveLength(1);
  expect(localPlan({level:'local',reason:'edit',member:'codex',request:'修复文案。暂时不要运行 npm test。'}).tasks[0].acceptance).toBe('');
});
it('shows pending usage during an actual reservation and replaces it with the receipt after completion',async()=>{
  const dir=makeRepo(),grantId=randomUUID(),demandId=randomUUID();
  const record={grant:{id:grantId},calls:1,phase:'running'} as CoordinationRecord;
  const read=async()=>usageSummary((await goalUsage(dir,record,demandId,true))!);
  await meterTurn(dir,'gemini',{kind:'task',grantId},undefined,async()=>{
    expect(await read()).toMatchObject({pending:1,missing:0,incomplete:false,planning:0,tokens:undefined});
    return {ok:true,stdout:'',stderr:'',exitCode:0,text:'done',durationMs:13,tokens:54};
  });
  expect(await read()).toMatchObject({pending:0,missing:0,incomplete:false,planning:0,tokens:54,execution:54});
});
it('only defers usage missing from a currently active grant, not abandoned or unrelated rows',()=>{
  const current:UsageRecord={grantId:'g',agent:'gemini',kind:'task',start:1,result:'started',inFlight:true};
  const live=goalTotals([current],'g','d',false,1);
  expect(live).toMatchObject({calls:1,reported:0,incomplete:false,rows:[{status:'started',inFlight:true}]});
  expect(goalTotals([current],'g','d',true,1).incomplete).toBe(true);
  expect(goalTotals([current],'g','d',false,2).incomplete).toBe(true);
  for (const old of [{...current,inFlight:undefined},{...current,result:'failed' as const},
    {...current,grantId:undefined,demandId:'d',kind:'lead' as const}]) {
    const summary=goalTotals([old],'g','d');
    expect(summary.incomplete).toBe(true);
    expect(summary.rows[0].inFlight).toBeUndefined();
  }
});
it('exposes actual call scope, prompt chars and vendor-specific cache semantics without invented totals',()=>{
  const rows=[
    {agent:'gemini',demandId:'d',tokens:24,duration:8,result:'failed',tokenUsage:{input:20,cacheRead:30,output:4},contextChars:{prompt:29}},
    {agent:'codex',grantId:'g',tokens:42,tokenUsage:{input:40,cacheRead:37,cacheInInput:true,output:2}},
    {agent:'codex',grantId:'g',tokens:99,tokenUsage:{scope:'unknown',input:90}},
  ] as unknown as UsageRecord[];
  const totals=goalTotals(rows,'g','d');
  expect(totals).toMatchObject({tokens:66,incomplete:true,reported:2,calls:3,failedCalls:1});
  expect(totals.rows[0]).toMatchObject({stage:'planning',promptChars:29,cacheRead:30,input:20,output:4});
  expect(totals.rows[1]).toMatchObject({stage:'execution',cacheInInput:true});
  expect(totals.rows[2].input).toBeUndefined();
});
it('ignores setup waits and resets idle on file or output observations without a tool label',()=>{
  const active=new GoalActivity();
  const r={id:'test',phase:'running',activity:[],live:{stage:'queued',since:0}} as unknown as WorkRound;
  for(let i=0;i<=12;i++) expect(active.sample(r,i*30000)).toBe(false);
  r.live={stage:'executing',since:390000};
  for(let i=13;i<=24;i++){
    if(i===21)r.live.lastOutputAt=i*30000;
    expect(active.sample(r,i*30000)).toBe(false);
  }
  for(let i=25;i<=36;i++){
    if(i===28)r.live.lastFileAt=i*30000;
    expect(active.sample(r,i*30000)).toBe(false);
  }
  expect(active.sample(r,1140000)).toBe(true);
});

it('keeps the read-only joint check without manufacturing permission to execute it as a command',()=>{
  const setupA=setup(split);
  setupA.joinCheck=joinCheckFor(split,'写好前后端，最后一起验收');
  expect(setupA.joinCheck).toMatchObject({taskId:'c',acceptance:'预约和展示实际接通。'});
  setupA.strategy=strategyFor(split,setupA);
  expect(setupA.strategy?.recommended).toBe('parallel');
  const c=initialChoice(setupA,split);
  expect(c).toMatchObject({combine:true,strategy:'parallel',afterFirst:false});
  expect(c.tasks.map(t=>t.taskId)).toEqual(['a','b']);
  expect(problem(split,setupA,c)).toBeUndefined();
  expect(bindTasks(split,setupA,c).map(t=>t.prompt).join('\n')).not.toContain('npm test');
  for(const invalid of [{...c,combine:false},{...c,tasks:c.tasks.slice(0,1)},
    {...c,tasks:[c.tasks[0],setupA.suggested.tasks[2]]},{...c,afterFirst:true}]){
    expect(problem(split,setupA,invalid)).toBeTruthy();
    expect(()=>bindTasks(split,setupA,invalid)).toThrow();
  }
  const merged=selectStrategy(setupA,c,'solo');
  expect(merged.tasks).toHaveLength(3);
  expect(bindTasks(split,setupA,merged)[0].prompt).toContain(split.tasks[2].instructions);
});

it.each([
  '检查两个模块并编写自动化测试。', '不修改任何文件。还要添加一个样例。',
  '不修改任何文件。新增测试。', '只读检查连接，接着修改 app.mjs。',
  '只读检查。编写测试并提交。', 'Do not modify files. Write a new app.js.',
  '只读检查。独立复核每次验收。', '只读验证，安装依赖。',
])('never reduces a separate responsibility to a checklist: %s',instructions=>{
  const plan=structuredClone(split);
  plan.tasks[2].instructions=instructions;
  expect(joinCheckFor(plan,'')).toBeUndefined();
});
it('respects explicit checkpoints, dependencies, shared files and final ownership',()=>{
  expect(joinCheckFor(split,'请第三位成员来验收')).toBeUndefined();
  expect(joinCheckFor(split,'每阶段单独验收')).toBeUndefined();
  expect(joinCheckFor(split,'两项任务请依次完成，最后只读检查。')).toBeUndefined();
  expect(joinCheckFor(split,'Do not run these tasks in parallel.')).toBeUndefined();
  expect(joinCheckFor(split,'',true)).toBeUndefined();
  for (const apply of [
    (p:Plan)=>p.tasks[2].agent='gemini', (p:Plan)=>p.tasks[2].dependsOn.pop(),
    (p:Plan)=>p.tasks[1].dependsOn.push('a'),
    (p:Plan)=>p.tasks[0].instructions+='修改 web/view.mjs。',
  ]){
    const p=structuredClone(split);apply(p);
    expect(joinCheckFor(p,'')).toBeUndefined();
  }
});

it('uses native planning, two separate Git worktrees and persists the final checklist without a third job',async()=>{
  const dir=makeRepo();
  writeFileSync(join(home,'config.json'),JSON.stringify({lead:'codex',enabledAgents:['codex','gemini'],
    routing:{backend:'codex',frontend:'gemini'},concurrency:2,review:false}));
  const worker=(id:'gemini'|'codex')=>new MockAdapter(id,(prompt,o)=>{
    if(o.mode!=='worker')return {text:JSON.stringify({reply:'两端可分别推进',plan:split}),tokens:7};
    const server=prompt.includes('server/booking.mjs');
    const folder=server?'server':'web';
    mkdirSync(join(o.cwd,folder),{recursive:true});
    writeFileSync(join(o.cwd,folder,server?'booking.mjs':'view.mjs'),'export const ready=true;');
    return {text:'已完成分工',sessionId:randomUUID(),tokens:31,tokenUsage:{scope:'turn',input:30,output:1,cacheRead:13}};
  },{version:id==='codex'?'codex-cli 0.179.0':'1.6.4'});
  const codex=worker('codex'),gemini=worker('gemini');
  const sessions=new ProjectSessions(()=>{},p=>Hub.open(p,{adapters:{codex,gemini}}),async()=>true);
  const work=new WorkCenter(sessions,async()=>true);
  sessions.coordinating=d=>work.isCoordinating(d);
  const confirm=vi.fn(async(_detail:string)=>true);
  const lead=new LeadCoordinator(sessions,work,confirm);
  try {
    await sessions.open(dir);
    await sessions.chat(dir,'前端和后端使用固定接口，分别修改、独立测试，最后一起验收。');
    const s=sessions.states[0], cid=s.conversationId, mid=s.messages.at(-1)!.id;
    const ready=await lead.handle(dir,cid,mid,{type:'prepare'}) as CoordinationSetup;
    const choice=initialChoice(ready,split);
    expect(ready.strategy?.recommended).toBe('parallel');
    expect(ready.joinCheck?.instructions).toBe(split.tasks[2].instructions);
    expect(problem(split,ready,choice)).toBeUndefined();
    const rec=await lead.handle(dir,cid,mid,{type:'start',revision:ready.revision,choice}) as CoordinationRecord;
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain(split.tasks[2].instructions);
    await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:48000});
    const final=await lead.handle(dir,cid,mid,{type:'status',id:rec.grant.id}) as CoordinationRecord;
    expect(final.message).not.toContain('失败');
    expect(final.phase).toBe('completed');
    expect(final.grant.joinCheck).toEqual(ready.joinCheck);
    expect(final.combination?.phase).toBe('pending');
    expect(final.tasks).toHaveLength(2);
    expect(final.tasks.map(t=>t.round?.outputTokens)).toEqual([1,1]);
    expect(final.tasks.map(t=>t.round?.cacheRead)).toEqual([13,13]);
    expect(final.usage).toMatchObject({calls:3,tokens:69,planningCalls:1,planningTokens:7});
    expect(codex.calls).toHaveLength(2);expect(gemini.calls).toHaveLength(1);
    expect(codex.calls[1].opts.cwd).not.toEqual(gemini.calls[0].opts.cwd);
    const reopen=await new WorkCenter(sessions,async()=>false).coordinationStatus(dir,rec.grant.id);
    expect(reopen.grant.joinCheck).toEqual(ready.joinCheck);
  } finally {
    work.stopAllCoordinations();
    sessions.stopAll();
    await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:20000});
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
},60000);
