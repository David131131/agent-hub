import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hub } from '../src/core/index.js';
import { settingsSchema, saveUsageSettings, usageSettings, usageReport } from '../src/core/usageStore.js';
import { saveSkills } from '../src/core/leadSkills/index.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { parseConversation } from '../desktop/electron/workspaces.js';
import { usageTiming } from '../desktop/electron/strategy.js';
import { projectHints, decideRoute } from '../desktop/electron/leadRouting.js';
import { makeRepo, tempDir, MockAdapter } from './helpers.js';
import type { CoordinationSetup, CoordinationRecord } from '../desktop/src/shared/coordination.js';
import type { UsageRecord } from '../src/core/usage.js';
let dir: string, home: string, sessions: ProjectSessions, work: WorkCenter, worker: MockAdapter;
const request='按 README.md 实现库存功能。新增 10 个测试，保持旧接口。不要把临时占位行为固化成测试。';
const state=()=>sessions.states[0];
const last=()=>state().messages.at(-1)!;
const plan={goal:'库存升级',summary:'实现库存',tasks:[{id:'fix',title:'添加库存',type:'backend',instructions:'新增 stock.js',acceptance:'响应库存查询',dependsOn:[]}]};
beforeEach(async()=>{
  home=tempDir();
  vi.stubEnv('AGENT_HUB_HOME',home);
  dir=makeRepo();
  writeFileSync(join(home,'config.json'),JSON.stringify({lead:'gemini',enabledAgents:['gemini'],review:false}));
  worker=new MockAdapter('gemini',(_,o)=>{
    if(o.mode!=='worker')return {text:JSON.stringify({reply:'已规划',plan}),tokens:88};
    writeFileSync(join(o.cwd,'stock.js'),'export const stock=42;');
    return {text:'已完成',sessionId:randomUUID(),tokens:33};
  },{version:'1.6.4'});
  sessions=new ProjectSessions(()=>{},p=>Hub.open(p,{adapters:{gemini:worker}}),async()=>true);
  await sessions.open(dir);
  work=new WorkCenter(sessions,async()=>{throw Error('unexpected second approval')});
  sessions.coordinating=d=>work.isCoordinating(d);
});
afterEach(async()=>{
  work.stopAllCoordinations();
  sessions.stopAll();
  await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:20000});
  for(const d of [home,dir])rmSync(d,{force:true,recursive:true,maxRetries:3});
  vi.unstubAllEnvs();
});
it('runs the entire documented request once under the approved native worker, with no Lead CLI invocation',async()=>{
  const confirm=vi.fn(async()=>true);
  const lead=new LeadCoordinator(sessions,work,confirm);
  await sessions.chat(dir,request);
  expect(last()).toMatchObject({leadRoute:{level:'local',member:'gemini',reason:'document'},planDecision:'pending'});
  const cid=state().conversationId,mid=last().id;
  const setup=await lead.handle(dir,cid,mid,{type:'prepare'}) as CoordinationSetup;
  expect(setup.strategy?.recommended).toBe('solo');
  expect(worker.calls).toHaveLength(0);
  expect((await usageReport(dir)).records).toHaveLength(0);
  const start=await lead.handle(dir,cid,mid,{type:'start',revision:setup.revision,choice:{...setup.suggested,strategy:'solo'}}) as CoordinationRecord;
  await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:30000});
  const final=await lead.handle(dir,cid,mid,{type:'status',id:start.grant.id}) as CoordinationRecord;
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(final.phase).toBe('completed');
  expect(final.usage).toMatchObject({calls:1,reported:1,tokens:33,localPlan:true,planningCalls:0,planningTokens:0,incomplete:false});
  expect(worker.calls).toHaveLength(1);
  expect(worker.calls[0].prompt.split('按 README.md 实现库存功能')).toHaveLength(2);
  expect(worker.calls[0].prompt).toContain(request);
  expect(worker.calls[0].opts.mode).toBe('worker');
  expect(worker.calls[0].opts.cwd).not.toBe(dir);
  expect(existsSync(join(dir,'stock.js'))).toBe(false);
});
it('uses a reduced planning prompt on ambiguous development, preserving the native schema and usage',async()=>{
  await sessions.chat(dir,'帮我添加库存提醒功能');
  expect(last()).toMatchObject({leadRoute:{level:'light'},planningUsage:{calls:1,tokens:88}});
  expect(worker.calls[0].opts.schema).toBeTruthy();
  expect(worker.calls[0].opts.systemPrompt).toContain('项目入口');
  expect(worker.calls[0].opts.mode).not.toBe('worker');
  await sessions.chat(dir,'继续调整');
  expect(worker.calls[1].opts.systemPrompt).not.toContain('项目入口（仅记录是否存在）');
});
it.each(['deep','smart','manual','economy'] as const)('persists only a project decision mode, %s',async leadMode=>{
  const settings=usageSettings(dir);
  saveUsageSettings(dir,{...settings,leadMode});
  expect(usageSettings(dir)).toEqual({...settings,leadMode});
  expect(settingsSchema.safeParse({...settings,leadMode:'automatic'}).success).toBe(false);
  expect(usageSettings(home).leadMode).toBeUndefined();
  await sessions.chat(dir,request);
  expect(worker.calls.length).toBe(leadMode==='deep'?1:0);
  if(leadMode==='manual')expect(last().leadRoute?.reason).toBe('manual');
});
it('never overrides custom skills',async()=>{
  saveSkills({disabled:[],preference:'先问清项目范围'});
  await sessions.chat(dir,request);
  expect(worker.calls).toHaveLength(1);
  expect(worker.calls[0].opts.systemPrompt).toContain('先问清项目范围');
});
it('never treats a link as documented requirements, even if cached',()=>{
  expect(projectHints(dir,'k').hasReadme).toBe(true);
  rmSync(join(dir,'README.md'));
  if(process.platform!=='win32')symlinkSync(join(home,'config.json'),join(dir,'README.md'));
  expect(projectHints(dir,'k').hasReadme).toBe(false);
});
it('keeps explicit parallel tasks on the planning path',()=>{
  const text='按 README.md 实现预约功能。前端使用 web/app.js，后端修改 api.js。';
  expect(decideRoute({text,mode:'economy',enabled:['gemini'],workers:['gemini'],preferred:'gemini',first:true,hasReadme:true}).level).toBe('deep');
});
it('computes time outside native calls without subtracting overlapping calls twice',()=>{
  const calls=[{start:70,duration:40},{start:20,duration:70}] as UsageRecord[];
  expect(usageTiming(calls,10,120)).toEqual({elapsedMs:110,overheadMs:20});
  expect(usageTiming(calls,10,100)).toEqual({elapsedMs:90});
});
it('rejects malformed persisted routing or usage records',async()=>{
  await sessions.chat(dir,request);
  const serialize=(patch:object)=>JSON.stringify({...state(),messages:[{...last(),...patch}]});
  expect(()=>parseConversation(serialize({}))).not.toThrow();
  expect(()=>parseConversation(serialize({plan:{tasks:[]}}))).toThrow();
  for(const rows of [null,'broken',[null]])expect(()=>parseConversation(serialize({planningUsage:{rows}}))).toThrow();
});
