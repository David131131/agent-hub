import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { makeRepo, tempDir, MockAdapter } from './helpers.js';
import { Hub, type Plan, type AgentId } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { loadWorkspace, findAsset } from '../desktop/electron/workspaces.js';
import { followUpPlan, type ImageDecision } from '../desktop/electron/imageHandoff.js';
import { boundReferences } from '../desktop/electron/taskReferences.js';
import type { CoordinationRecord, CoordinationSetup } from '../desktop/src/shared/coordination.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { selectSkills, skillSettings, skillIds, preferencesSchema } from '../src/core/leadSkills/index.js';

const text='让 Gemini 参考这张图生成一张新横幅插画。然后只安排 Codex 一个开发任务，用这张新图做网站并测试。';
const example={name:'mira.png', bytes:readFileSync('desktop/public/mascots/gemini-idle.png')};
const created={name:'scene.png', bytes:readFileSync('desktop/build/icon.png')};
const goal='用新横幅做一个单页网站';
const plan: Plan = {goal,summary:'实现网站',tasks:[{id:'site',title:'实现电台',agent:'codex',type:'frontend',
  instructions:'仅把本轮新图用于网页，不要重新生图。',dependsOn:[],acceptance:'手机端图片可以显示。'}]};
const sender=(artist:AgentId='gemini')=>({agent:artist,prompt:'绘制山顶上的电台，黄昏，画面左侧留白。'});
let failure: unknown;
let dir:string, home:string, cid:string, projects:ProjectSessions, work:WorkCenter, coordinator:LeadCoordinator;
let answer:ImageDecision, receipts:string[], modelPlan:Plan|null, generate:boolean, changes:()=>void;
let claude:MockAdapter,gemini:MockAdapter,codex:MockAdapter, secondary:number, images:Buffer[];
const latest=()=>projects.states[0].messages.at(-1)!;
const send=(share=true)=>projects.chat(dir,text,undefined,cid,{mode:'chat',files:[example],shareReferences:share});
const idle=()=>vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:45000,interval:50});
async function reopen(){
  const adapters={claude,gemini,codex};
  projects=new ProjectSessions(()=>{},path=>Hub.open(path,{adapters}),async()=>{secondary++;return true;});
  cid=(await projects.open(dir)).workspace.state.conversationId;
  work=new WorkCenter(projects,async()=>{secondary++;return true;});
  projects.coordinating=d=>work.isCoordinating(d);
  coordinator=new LeadCoordinator(projects,work,async()=>{secondary++;return true;});
  failure=undefined;
  projects.proposeHandoff=async request=>{const result=await coordinator.proposeImage(request,async (title,detail)=>{
    receipts.push(title+'\n'+detail);return answer;
  });
  const start=result?.start;
  return result && {...result,start:start?async(message)=>{
    try {await start(message);} catch(err) {failure=err; throw err;}
  }:undefined};
  };
}
beforeEach(async()=>{
  dir=makeRepo();home=tempDir();
  vi.stubEnv('AGENT_HUB_HOME',home);
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('test attempts network');}));
  writeFileSync(join(home,'config.json'),JSON.stringify({lead:'claude',review:false,enabledAgents:['claude','gemini','codex']}));
  modelPlan=plan;answer='develop';receipts=[];images=[];generate=true;changes=()=>{};secondary=0;
  claude=new MockAdapter('claude',()=>({structured:{reply:'制作新图并安排开发',plan:modelPlan,image:sender()},tokens:11}));
  gemini=new MockAdapter('gemini',(_,o)=>{
    changes();
    if(generate)writeFileSync(join(o.cwd,'result.png'),created.bytes);
    return {text:'艺术素材',tokens:33};
  });
  codex=new MockAdapter('codex',(_,o)=>{
    images=(o.images??[]).map(name=>readFileSync(name));
    writeFileSync(join(o.cwd,'hero.png'),images[0]??'');
    writeFileSync(join(o.cwd,'index.html'),'<img src="hero.png">');
    return {text:'加入图片。',tokens:77,sessionId:randomUUID()};
  },{version:'codex-cli 0.179.0'});
  await reopen();
});
afterEach(async()=>{
  work.stopAllCoordinations();projects.stopAll();await idle();
  vi.unstubAllGlobals();vi.unstubAllEnvs();
  for(const path of [dir,home])rmSync(path,{recursive:true,force:true,maxRetries:3});
});
const record=async()=>coordinator.handle(dir,cid,latest().id,{type:'status',id:latest().coordinationId!}) as Promise<CoordinationRecord>;
it('uses one explicit approval, preserves the approved original and forwards the verified new file first',async()=>{
  await send();
  await idle();
  if(failure)throw failure;
  expect(receipts,latest().content).toHaveLength(1);
  expect(receipts[0]).toContain('mira.png');
  expect(receipts[0]).toContain('仅把本轮新图');
  expect(latest(),JSON.stringify(latest().imageJob)).toMatchObject({planDecision:'executed',imageJob:{flow:{state:'ready'}}});
  const r=await record();
  expect(r.phase,r.tasks[0]?.message).toBe('completed');
  expect(secondary).toBe(0);
  expect(images).toEqual([created.bytes,example.bytes]);
  expect(claude.calls).toHaveLength(1);expect(codex.calls).toHaveLength(1);expect(gemini.calls).toHaveLength(1);
  expect(r.usage).toMatchObject({calls:3,tokens:121});
  expect(r.grant.tasks[0].member).toBe('codex');
  expect(r.grant.callLimit).toBe(2);
  const original=latest().id;
  await reopen();
  await expect(coordinator.handle(dir,cid,original,{type:'prepare'})).rejects.toThrow();
  expect(codex.calls).toHaveLength(1);
},60000);
it('makes image-only approval distinct from permission to start development',async()=>{
  answer='image';await send(false);
  expect(receipts).toHaveLength(1);
  expect(latest()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(latest().references).toHaveLength(1);
  expect(gemini.calls[0].opts.images??[]).toHaveLength(0);
  expect(codex.calls).toHaveLength(0);
});
it('cancel means no native image or downstream task and no automatic retry',async()=>{
  answer='cancel';await send();
  expect(receipts).toHaveLength(1);
  expect(latest().imageJob?.status).toBe('declined');
  expect(latest().pendingImage).toBeUndefined();
  expect(gemini.calls).toHaveLength(0);expect(codex.calls).toHaveLength(0);
});
it('stages a durable, inert plan before CLI work, then restores without replanning after restart',async()=>{
  generate=false;
  let staged:string|undefined;
  changes=()=>{staged=loadWorkspace(dir)?.messages.at(-1)?.pendingImage?.binding;};
  await send();
  expect(staged).toMatch(/^[a-f0-9]{64}$/);
  expect(latest().plan).toBeUndefined();
  expect(latest().planningUsage).toMatchObject({tokens:44});
  expect(latest().pendingImage?.binding).toBe(staged);
  const before=latest();
  await reopen();
  expect(latest().imageJob?.flow?.state).toBe('waiting');
  const restore=()=>projects.recoverImagePlan(dir,cid,before.id,created);
  const results=await Promise.allSettled([restore(),restore()]);
  expect(results.map(r=>r.status)).toEqual(['fulfilled','rejected']);
  expect(latest()).toMatchObject({planDecision:'pending',plan,demandId:before.demandId,
    imageJob:{status:'failed',flow:{state:'recovered'}}});
  expect(latest().pendingImage).toBeUndefined();
  expect(boundReferences(projects.states[0],latest())).toHaveLength(2);
  expect(readFileSync(findAsset(projects.states[0],latest().artifact!.id).path)).toEqual(created.bytes);
  await reopen();
  await expect(restore()).rejects.toThrow();
  expect(codex.calls).toHaveLength(0);
  const setup=await coordinator.handle(dir,cid,before.id,{type:'prepare'}) as CoordinationSetup;
  await coordinator.handle(dir,cid,before.id,{type:'start',choice:setup.suggested,revision:setup.revision});
  await idle();
  expect((await record()).usage).toMatchObject({calls:3,tokens:121});
  expect(claude.calls).toHaveLength(1);expect(gemini.calls).toHaveLength(1);expect(codex.calls).toHaveLength(1);
  expect(images[0]).toEqual(created.bytes);
},60000);
it('refuses malformed recovery requests and preserves the original plan',async()=>{
  generate=false;await send();const before=latest();
  const restore=(file:typeof created)=>projects.recoverImagePlan(dir,cid,before.id,file);
  validateIpc('hub:recoverImagePlan',[dir,cid,before.id,created]);
  for(const file of [{...created,path:'/tmp/arbitrary'}, {...created,name:'../image.png'}, {...created,name:'foo.txt'}]){
    expect(()=>validateIpc('hub:recoverImagePlan',[dir,cid,before.id,file])).toThrow();
  }
  await expect(restore({...created,bytes:created.bytes.subarray(0,23)})).rejects.toThrow();
  await expect(projects.recoverImagePlan(dir,randomUUID(),before.id,created)).rejects.toThrow();
  expect(latest()).toBe(before);
  expect(codex.calls).toHaveLength(0);
});
it('keeps the image and does not execute after the project was edited during generation',async()=>{
  changes=()=>writeFileSync(join(dir,'manual.md'),'keep me');
  await send();
  expect(latest()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(latest().imageJob?.reason).toContain('请核对');
  expect(codex.calls).toHaveLength(0);
  expect(readFileSync(join(dir,'manual.md'),'utf8')).toBe('keep me');
});
it('keeps a development request when the lead returned just the image call',async()=>{
  modelPlan=null;answer='image';await send();
  expect(latest().plan?.tasks[0]).toMatchObject({agent:'codex',instructions:text});
  expect(followUpPlan('让 Gemini 生成图片，然后先别开发', ['gemini','codex'])).toBeNull();
  expect(followUpPlan('让 Gemini 生成图片，然后让 Codex 实现网站', ['codex','codex@alice'])).toBeNull();
  expect(followUpPlan('让 Gemini 生成图片，然后让 Kimi 开发', ['gemini','kimi'])).toBeNull();
});
it('selects the four new packaged skills conditionally and permits disabling all of them',()=>{
  const prefs=skillSettings();
  expect(selectSkills(text,prefs)).toEqual(expect.arrayContaining(['artifact-handoff','verification-planner','efficient-validation']));
  expect(selectSkills('修复网页上的图片加载失败',prefs)).toContain('targeted-repair');
  expect(selectSkills('先讨论网站的设计方向',prefs)).not.toContain('artifact-handoff');
  expect(selectSkills('你好',prefs)).toEqual(['communication']);
  expect(selectSkills(text,preferencesSchema.parse({...prefs,disabled:[...skillIds]}))).toEqual([]);
});
