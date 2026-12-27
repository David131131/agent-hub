import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { makeRepo, tempDir, MockAdapter } from './helpers.js';
import { Hub, type Plan, type AgentId } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { loadWorkspace, findAsset, saveWorkspace } from '../desktop/electron/workspaces.js';
import { ProjectWorkspace } from '../desktop/src/shared/workspace.js';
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
it.each(['gemini', 'codex'] as const)('reports a failed direct %s image attempt separately from a subsequent success',async agent=>{
  let fail=true;
  const artist=new MockAdapter(agent,(_,o)=>{
    if(fail)return {ok:false,tokens:43,error:'HTTP 503',exitCode:1};
    writeFileSync(join(o.cwd,'result.png'),created.bytes);
    return {tokens:27};
  });
  if(agent==='gemini')gemini=artist;
  else codex=artist;
  await reopen();
  const direct=()=>projects.chat(dir,'画一张封面',undefined,cid,{mode:agent==='codex'?'codex-image':'gemini-image',files:[example]});
  await direct();
  const first=latest();
  expect(first.isError).toBe(true);
  expect(first.planningUsage).toMatchObject({calls:1,planningCalls:0,failedCalls:1,tokens:43,rows:[{agent,stage:'media'}]});
  expect(projects.states[0].messages.at(-2)).toMatchObject({demandId:first.demandId,agent});
  expect(first.demandId).toBeTruthy();
  fail=false;
  await direct();
  const second=latest();
  expect(second.artifact?.kind).toBe('image');
  expect(second.demandId).not.toBe(first.demandId);
  expect(second.planningUsage).toMatchObject({calls:1,planningCalls:0,failedCalls:0,tokens:27,rows:[{agent,stage:'media'}]});
  expect(claude.calls).toHaveLength(0);
  expect(artist.calls).toHaveLength(2);
  expect(receipts).toHaveLength(0);
  await reopen();
  expect(latest().planningUsage?.tokens).toBe(27);
  expect(projects.states[0].messages.find(m=>m.id===first.id)?.planningUsage?.tokens).toBe(43);
});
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
it.each([
  ['smart',undefined,true],
  ['deep',true,true],
  ['economy',true,false],
  ['native',true,false],
  ['smart',false,false],
] as const)('binds %s page verification to the actual image handoff consent (browser %s)',async(mode,browserChecks,extended)=>{
  projects.stopAll();
  writeFileSync(join(home,'config.json'),JSON.stringify({lead:'claude',review:false,enabledAgents:['claude','gemini','codex'],
    verification:{enabled:true,mode,browserChecks}}));
  modelPlan={...plan,goal:'用新横幅做单页网站音乐播放器，支持搜索与收藏。'};
  await reopen();
  const visits: boolean[]=[];
  coordinator.batchPage=async input=>{
    visits.push(input.extended===true);
    return [{name:'页面验收 · 布局',state:'passed'}];
  };
  await send();
  await idle();
  if(failure)throw failure;
  expect(receipts,latest().content).toHaveLength(1);
  expect(receipts[0].includes('临时离线页面')).toBe(extended);
  expect(visits).toEqual(browserChecks===false?[]:[extended]);
  const r=await record();
  expect(r.phase,r.tasks[0]?.message).toBe('completed');
  const v=r.tasks[0].round?.validation;
  expect(v).toMatchObject({mode,checks:0});
  expect(v?.local).toBeGreaterThanOrEqual(1);
  expect(!!v?.extended).toBe(extended);
  expect(r.usage).toMatchObject({calls:3,tokens:121,validation:[v]});
  expect(codex.calls[0].prompt.includes('7 种尺寸')).toBe(mode!=='native' && browserChecks!==false);
  expect(codex.calls).toHaveLength(1);
  expect(secondary).toBe(0);
},60000);

it('makes image-only approval distinct from permission to start development',async()=>{
  answer='image';await send(false);
  expect(receipts).toHaveLength(1);
  expect(latest()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(latest().references).toHaveLength(1);
  expect(gemini.calls[0].opts.images??[]).toHaveLength(0);
  expect(codex.calls).toHaveLength(0);
});
it('preserves all task details when only the explicitly requested developer is missing',async()=>{
  modelPlan={...plan,tasks:[{...plan.tasks[0],agent:undefined}]};
  answer='image';
  await send();
  expect(receipts).toHaveLength(1);
  expect(latest().plan).toEqual(plan);
  expect(codex.calls).toHaveLength(0);
});
it('reloads a sealed image after interruption before metering finishes without replaying the original consent',async()=>{
  const original=ProjectWorkspace.prototype.checkpointVerifiedImage;
  let snapshot:ReturnType<typeof loadWorkspace>=null;
  const checkpoint=vi.spyOn(ProjectWorkspace.prototype,'checkpointVerifiedImage')
    .mockImplementation(function (this:ProjectWorkspace,message) {
      original.call(this,message);
      snapshot=loadWorkspace(dir);
      throw Error('interrupt before collecting usage');
    });
  try { await send(); } finally {checkpoint.mockRestore();}
  if (!snapshot) throw Error('Missing durable, sealed image');
  expect(codex.calls).toHaveLength(0);
  saveWorkspace(dir,snapshot);
  await reopen();
  const saved=latest();
  expect(saved).toMatchObject({plan,planDecision:'pending',imageJob:{status:'generated',flow:{state:'ready'}}});
  expect(saved.pendingImage).toBeUndefined();
  expect(saved.coordinationId).toBeUndefined();
  expect(boundReferences(projects.states[0],saved)).toHaveLength(2);
  expect(readFileSync(findAsset(projects.states[0],saved.artifact!.id).path)).toEqual(created.bytes);
  expect(codex.calls).toHaveLength(0);
  const setup=await coordinator.handle(dir,cid,saved.id,{type:'prepare'}) as CoordinationSetup;
  await coordinator.handle(dir,cid,saved.id,{type:'start',choice:setup.suggested,revision:setup.revision});
  await idle();
  expect(secondary).toBeGreaterThanOrEqual(1);
  expect(codex.calls).toHaveLength(1);
  expect(gemini.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(1);
  expect((await record()).usage).toMatchObject({calls:3,tokens:121});
},60000);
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

it('keeps one developer when a subsequent clause names the artist as the source',()=>{
  const actual='请让 Gemini 生成一张横幅插画。然后只安排 Codex 一个开发任务，把本轮 Gemini 新图原样复制到网站并作为主视觉。';
  expect(followUpPlan(actual,['claude','codex','gemini'])?.tasks[0]).toMatchObject({agent:'codex',instructions:actual});
  expect(followUpPlan('让 Gemini 生图，然后请 Codex 负责实现，再让 Claude 负责复核。',['codex','claude'])).toBeNull();
  expect(followUpPlan('Generate a banner. Then have Codex build the page.',['codex'])?.tasks[0].agent).toBe('codex');
});
it('keeps media and development usage together on a classic, explicitly approved execution', async()=>{
  answer='image';
  await send();
  const id=latest().id;
  projects.action(dir,{type:'assign',messageId:id,taskId:'site',agent:'codex'});
  await projects.execute(dir,id,undefined,async()=>'worktree');
  const completed=projects.states[0].messages.find(m=>m.id===id)!;
  expect(completed.planDecision).toBe('executed');
  expect(completed.planningUsage).toMatchObject({calls:3,tokens:121,planningCalls:1,failedCalls:0});
  expect(completed.planningUsage!.rows.map(row=>row.stage)).toEqual(['planning','media','execution']);
  expect(completed.planningUsage!.handoffMs).toBeGreaterThanOrEqual(0);
  expect(completed.planningUsage!.localChecks).toBeGreaterThan(0);
  await reopen();
  expect(projects.states[0].messages.find(m=>m.id===id)?.planningUsage).toEqual(completed.planningUsage);
},60000);

it('checks both approved originals when the user requests the new banner and attached cover unchanged',async()=>{
  const request='让 Gemini 参考附件中的专辑封面生成一张新横幅。请 Codex 把生成的新图和附件的方形封面原样复制到开发副本，制作播放器。';
  modelPlan={...plan,tasks:[{...plan.tasks[0],instructions:'原样复制两张图片，分别做横幅和封面。'}]};
  const prompts:string[]=[];
  projects.stopAll();
  codex=new MockAdapter('codex',(prompt,o)=>{
    prompts.push(prompt);
    images=(o.images??[]).map(name=>readFileSync(name));
    writeFileSync(join(o.cwd,'hero.png'),images[0]);
    writeFileSync(join(o.cwd,'cover.png'),images[1]);
    writeFileSync(join(o.cwd,'index.html'),'<img src="hero.png"><img src="cover.png">');
    return {text:'已接入。',tokens:72,sessionId:randomUUID()};
  },{version:'codex-cli 0.179.0'});
  await reopen();
  await projects.chat(dir,request,undefined,cid,{mode:'chat',files:[example],shareReferences:true});
  await idle();
  if(failure)throw failure;
  const r=await record();
  expect(receipts).toHaveLength(1);
  expect(images).toEqual([created.bytes,example.bytes]);
  expect(prompts).toHaveLength(1);
  expect(r.tasks[0].round?.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({name:'新图原件',state:'passed'}),
    expect.objectContaining({name:'随附图片原件',state:'passed'}),
  ]));
  expect(prompts[0]).not.toContain('其他附件仅供参考');
  expect(r.usage).toMatchObject({calls:3,tokens:116});
},60000);

it.each([['codex','claude'],['gemini','gemini'],['gemini','codex']] as const)(
  'delivers %s art to %s natively, including the same vendor in separate roles',async(artist,member)=>{
    const appointed={...plan,tasks:[{...plan.tasks[0],agent:member}]};
    const creator=randomUUID(), worker=randomUUID();
    const prompts:string[]=[];
    const make=(id:AgentId)=>new MockAdapter(id,(p,o)=>{
      if(o.isolatedMedia){
        expect(id).toBe(artist);
        writeFileSync(join(o.cwd,'result.png'),created.bytes);
        return {text:'图已生成',sessionId:creator,tokens:31};
      }
      if(o.mode==='worker'){
        expect(id).toBe(member);
        expect(o.resumeId).toBeUndefined();
        prompts.push(p);
        images=(o.images??[]).map(name=>readFileSync(name));
        writeFileSync(join(o.cwd,'art.jpg'),images[0]??'');
        writeFileSync(join(o.cwd,'index.html'),'<img src="art.jpg">');
        return {text:'已接入。',tokens:72,sessionId:worker};
      }
      return {structured:{reply:'先完成生成，再执行开发。',plan:appointed,image:sender(artist)},tokens:12};
    },id==='codex'?{version:'codex-cli 0.179.0'}:{});
    projects.stopAll();
    claude=make('claude');gemini=make('gemini');codex=make('codex');
    await reopen();
    coordinator.batchPage=async()=>[{name:'页面验收 · 布局',state:'passed'}];
    await projects.chat(dir,'让 '+artist+' 参考这张图生成一张全新横幅插画。然后请 '+member+' 开发网站，原样复制新图。',undefined,cid,
      {mode:'chat',files:[example],shareReferences:true});
    await idle();
    if(failure)throw failure;
    expect(receipts,latest().content).toHaveLength(1);
    const r=await record();
    expect(r.phase,r.tasks[0]?.message).toBe('completed');
    expect(r.tasks[0].round?.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({name:'新图原件',state:'passed'}),
      expect.objectContaining({name:'页面验收 · 布局',state:'passed'}),
    ]));
    expect(r.tasks[0].round?.checks?.some(c=>c.name==='随附图片原件')).toBe(false);
    expect(r.usage).toMatchObject({calls:3,tokens:115,planningCalls:1});
    expect(r.usage!.handoffMs).toBeGreaterThanOrEqual(0);
    expect(r.usage!.localChecks).toBeGreaterThanOrEqual(2);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('7 种尺寸');
    expect(prompts[0]).not.toContain(creator);
    expect(images).toEqual([created.bytes,example.bytes]);
    expect(secondary).toBe(0);
  },60000);

it.each([true,false])('sends one targeted layout repair without another image or full log, fixes=%s',async fixes=>{
  const id=randomUUID();
  const locations:string[]=[];
  let rounds=0;
  projects.stopAll();
  codex=new MockAdapter('codex',(_,o)=>{
    locations.push(o.cwd);
    if(!o.resumeId){
      writeFileSync(join(o.cwd,'hero.png'),readFileSync(o.images![0]));
      writeFileSync(join(o.cwd,'index.html'),'<img src="hero.png">');
    }else{
      expect(o.resumeId).toBe(id);
      expect(o.images?.length??0).toBe(0);
      writeFileSync(join(o.cwd,'style.css'),'body{width:100%}');
    }
    return {text:'核对了界面。',tokens:41,sessionId:id};
  },{version:'codex-cli 0.179.0'});
  await reopen();
  coordinator.batchPage=async()=>{
    rounds++;
    return [{name:'页面验收 · 布局',state:fixes&&rounds===2?'passed':'failed',detail:'横向溢出 · 390×844 深 16 像素'},
      ...(rounds===1?[{name:'页面验收 · 频道',state:'skipped' as const,detail:'未能安全核实频道切换与还原。'}]:[]),
      {name:'页面验收 · 控制台',state:'passed',detail:'never-send-raw-output'.repeat(256)}];
  };
  await send();
  await idle();
  if(failure)throw failure;
  const r=await record();
  expect(codex.calls,r.message+' '+r.tasks[0].message).toHaveLength(2);
  expect(codex.calls[1].prompt).toContain('390×844 深 16 像素');
  expect(codex.calls[1].prompt).not.toContain('never-send-raw-output');
  expect(rounds).toBe(2);
  expect(locations[1]).toBe(locations[0]);
  expect(gemini.calls).toHaveLength(1);
  expect(r.usage).toMatchObject({calls:4,tokens:126});
  expect(r.usage!.rows.at(-1)?.phase).toBe('repair');
  expect(r.usage!.validation).toMatchObject([
    {member:'codex',priorAttempt:true,mode:'smart'},
    {member:'codex',priorAttempt:false,mode:'smart'},
  ]);
  expect(r.usage!.localChecks).toBe(r.usage!.validation!.reduce((n,v)=>n+(v.local??0),0));
  expect((await record()).usage?.validation).toEqual(r.usage!.validation);
  if(fixes)expect(r.phase,r.message).toBe('completed');
  else expect(r.phase).not.toBe('completed');
},60000);
