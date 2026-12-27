import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MockAdapter, makeRepo, tempDir } from './helpers.js';
import { Hub, type Plan, type MediaRequest } from '../src/core/index.js';
import { explicitArtwork, imageCandidates, imageIntent } from '../src/core/imageIntent.js';
import { readImageCall } from '../src/core/imageDelegation.js';
import { renderScore } from '../src/core/studio.js';
import { usageSettings, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { ProjectSessions, type PermissionDialog } from '../desktop/electron/sessions.js';
import { ConsultationCenter } from '../desktop/electron/consultations.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { withReferences } from '../src/core/references/index.js';
import { runWithReferences, validSelection } from '../src/core/references/native.js';
import { ConfigSchema } from '../src/core/config.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import type { CoordinationRecord, CoordinationSetup } from '../desktop/src/shared/coordination.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { boundReferences } from '../desktop/electron/taskReferences.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';

const plan: Plan = { goal: '制作一张首页主视觉并接入页面', summary: '接入已生成的图片',
  tasks:[{id:'hero',title:'接入主视觉',agent:'codex',instructions:'使用提供的生成图并核对原始素材。',dependsOn:[],type:'frontend',acceptance:'显示主视觉'}] };
const image = {agent:'gemini',prompt:'一片暖色的海，横向主视觉'};
const artwork = readFileSync('desktop/build/icon.png');
const design = {name:'design.png',bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')};
const notes = {name:'brief.md',bytes:Buffer.from('暖色而克制 M913')};
const score = { notes:[{pitch:64, start:0, duration:0.3, velocity:0.7, voice:'keys'}] };
const recording = {name:'sample.wav',bytes:renderScore(score)};
const style = {tempo:'medium',mood:'calm',pulse:'straight',instruments:['keys','bass']};
const prompt = '按这张图的风格让 Gemini 生成一张新的主视觉，然后让 Codex 把它用在首页。';
let home: string, dir: string, cid: string, projects: ProjectSessions, work: WorkCenter;
let approvals: string[], decision: PermissionDialog, reply: Record<string, unknown>, music: unknown;
let codex: MockAdapter, gemini: MockAdapter, claude: MockAdapter;
let workerImages: Buffer[], sourceImages: Buffer[], made: boolean;
const files = [design, notes];
async function open() {
  projects = new ProjectSessions(()=>{}, path=>Hub.open(path,{adapters:{claude,codex,gemini}}),
    async (...args) => {
      if (args[1].kind === 'worker') approvals.push(args[1].detail);
      return decision(...args);
    });
  const { workspace } = await projects.open(dir);
  cid = workspace.state.conversationId;
  work = new WorkCenter(projects,async()=>true);
  projects.coordinating=d=>work.isCoordinating(d);
}
const send = (text=prompt, media?:MediaRequest) => projects.chat(dir,text,undefined,cid,media);
const latest = () => projects.states[0].messages.at(-1)!;
beforeEach(async () => {
  home=tempDir(); dir=makeRepo();
  vi.stubEnv('AGENT_HUB_HOME',home);
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('No real network in this suite');}));
  writeFileSync(join(home,'config.json'),JSON.stringify({lead:'claude',review:false,enabledAgents:['claude','codex','gemini']}));
  approvals=[];workerImages=[];sourceImages=[];made=true;
  decision=async()=>true;reply={reply:'已安排制作，开发待确认',plan,image};music=style;
  claude=new MockAdapter('claude',()=>({structured:reply,tokens:10}));
  gemini=new MockAdapter('gemini',(_p,o)=>{
    if (o.mode==='readonly') return {text:JSON.stringify(music),tokens:23};
    sourceImages = (o.images??[]).map(f=>readFileSync(f));
    if (made) writeFileSync(join(o.cwd,'result.png'),artwork);
    return {text:'图片已写入',tokens:20};
  });
  codex=new MockAdapter('codex',(_p,o)=>{
    if (o.mode==='readonly') return { structured:score,tokens:12 };
    workerImages = (o.images??[]).map(f=>readFileSync(f));
    if (workerImages[0]) writeFileSync(join(o.cwd,'hero.png'),workerImages[0]);
    writeFileSync(join(o.cwd,'index.html'),'<img src="hero.png">');
    return {text:'已接入',tokens:31,sessionId:randomUUID()};
  },{version:'codex-cli 0.179.0'});
  await open();
});
afterEach(async()=>{
  work.stopAllCoordinations();projects.stopAll();
  await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:30000});
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  for (const path of [home,dir]) rmSync(path,{recursive:true,force:true,maxRetries:3});
});
async function coordinate(confirm: (text:string)=>Promise<boolean>) {
  const lead = new LeadCoordinator(projects,work,confirm);
  const mid=latest().id;
  const setup = await lead.handle(dir,cid,mid,{type:'prepare'}) as CoordinationSetup;
  expect(setup.suggested.tasks[0].member).toBe('codex');
  const start=await lead.handle(dir,cid,mid,{type:'start',revision:setup.revision,choice:setup.suggested}) as CoordinationRecord;
  await vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:30000});
  return lead.handle(dir,cid,mid,{type:'status',id:start.grant.id}) as Promise<CoordinationRecord>;
}
it('keeps the artifact and plan together, reopens, coordinates on a Git candidate, and forwards each original exactly once', async()=>{
  await send(prompt,{mode:'chat',files,shareReferences:true});
  expect(latest()).toMatchObject({imageJob:{agent:'gemini',status:'generated'},planDecision:'pending',artifact:{kind:'image'}});
  expect(Object.keys(claude.calls[0].opts.schema?.properties as object)).toContain('image');
  expect(sourceImages).toEqual([design.bytes]);
  expect(approvals.join(' ')).toContain('design.png');
  expect(gemini.calls[0].prompt).toContain('generate_image');
  expect(gemini.calls[0].prompt).not.toContain('M913');
  expect(gemini.calls[0].opts).toMatchObject({isolatedMedia:true,mode:'worker'});
  expect(existsSync(gemini.calls[0].opts.cwd)).toBe(false);
  expect(existsSync(claude.calls[0].opts.images![0])).toBe(false);
  expect(codex.calls).toHaveLength(0);
  const saved = JSON.stringify(loadWorkspace(dir));
  expect(saved).not.toMatch(/agent-hub-(?:references|media)-|M913|iVBORw0KGgo/);
  expect(latest().planningUsage).toMatchObject({calls:2,tokens:30,planningCalls:1,planningTokens:10});
  expect(latest().planningUsage?.rows.map(r=>r.stage)).toEqual(['planning','media']);
  const artifact=latest().artifact!;
  expect(latest().references?.map(p=>p.name)).toEqual([artifact.name,design.name,notes.name]);
  await open();
  let approval='';
  const record=await coordinate(async s=>{approval=s;return true;});
  expect(approval).toContain(artifact.name);
  expect(approval).toContain('brief.md');
  expect(record.phase, record.tasks[0].message).toBe('completed');
  expect(record.calls).toBe(1);
  expect(record.tasks[0].round?.referenceNames).toEqual([artifact.name,design.name,notes.name]);
  expect(record.tasks[0].round?.files).toContain('hero.png');
  expect(workerImages.length, JSON.stringify({
    agents: projects.states[0].liveTasks.map(t=>[t.agent,t.status,t.error]), approvals,
    claude:claude.calls.map(c=>[c.opts.mode,c.opts.images?.length]),gemini:gemini.calls.map(c=>[c.opts.mode,c.opts.images?.length]),codex:codex.calls.map(c=>[c.opts.mode,c.opts.images?.length]),
  })).toBe(2);
  expect(workerImages[0].equals(artwork) && workerImages[1].equals(design.bytes)).toBe(true);
  expect(codex.calls[0].prompt).toContain('M913');
  expect(existsSync(codex.calls[0].opts.images![0])).toBe(false);
  expect(existsSync(join(dir,'hero.png'))).toBe(false);
  expect((await usageReport(dir)).today).toBe(3);
},60000);
it('asks the actual classic worker and sends only compatible formats to it',async()=>{
  await send(prompt,{mode:'chat',files:[design,recording],shareReferences:true});
  projects.action(dir, {type:'assign',messageId:latest().id,taskId:'hero',agent:'codex'});
  await projects.execute(dir,latest().id,undefined,async()=>'worktree');
  expect(approvals.some(item=>item.includes('sample.wav')&&item.includes('未转交'))).toBe(true);
  expect(workerImages.length, JSON.stringify({
    agents: projects.states[0].liveTasks.map(t=>[t.agent,t.status,t.error]), approvals,
    claude:claude.calls.map(c=>[c.opts.mode,c.opts.images?.length]),gemini:gemini.calls.map(c=>[c.opts.mode,c.opts.images?.length]),codex:codex.calls.map(c=>[c.opts.mode,c.opts.images?.length]),
  })).toBe(2);
  expect(workerImages[0].equals(artwork) && workerImages[1].equals(design.bytes)).toBe(true);
  expect(codex.calls[0].opts.referenceFiles??[]).toHaveLength(0);
  expect(existsSync(join(dir,'hero.png'))).toBe(false);
},60000);
it('refuses a same-sized replacement during the final confirmation without dispatching the worker',async()=>{
  await send(prompt,{mode:'chat',files,shareReferences:true});
  const path=projects.asset(dir,cid,latest().artifact!.id).path;
  const record=await coordinate(async()=>{writeFileSync(path,Buffer.alloc(artwork.length));return true;});
  expect(record.tasks[0].phase).toBe('blocked');
  expect(codex.calls).toHaveLength(0);
},60000);
it('does not pass originals to the artist or task when sharing is off, but retains the newly generated image',async()=>{
  await send(prompt,{mode:'chat',files,shareReferences:false});
  expect(sourceImages).toEqual([]);
  expect(approvals.join('')).not.toContain('design.png');
  expect(latest().references?.map(p=>p.name)).toEqual([latest().artifact!.name]);
  expect(claude.calls[0].prompt).toContain('M913');
});
it('uses just one extra reader for a mixed Gemini turn and never forwards the recording to Claude', async()=>{
  projects.stopAll();
  writeFileSync(join(home,'config.json'), JSON.stringify({lead:'gemini', review:false, enabledAgents:['gemini','claude']}));
  const pdf = {name:'palette.pdf', bytes:Buffer.from('%PDF-1.5 fixture')};
  claude=new MockAdapter('claude',(p,o)=>{
    expect(o.mode).toBe('readonly');
    expect(p).toContain('input-1.pdf');
    expect(readFileSync(join(o.cwd,'input-1.pdf'))).toEqual(pdf.bytes);
    return {text:'PDF-M913',tokens:10};
  });
  gemini=new MockAdapter('gemini',(p,o)=>{
    expect(o.referenceFiles).toHaveLength(1);
    expect(readFileSync(o.referenceFiles![0])).toEqual(recording.bytes);
    expect(p).toContain('PDF-M913');
    expect(p).toContain('M913');
    expect(p).not.toContain('后续任务不直接持有附件');
    return {structured:{reply:'收到',plan:null},tokens:20};
  });
  await open();
  await send('分析这段音乐与文档的关系',{mode:'chat',shareReferences:true,
    expectedRecipients:['gemini','claude'],files:[recording,pdf,notes]});
  expect(latest().content).toBe('收到');
  expect(claude.calls).toHaveLength(1);
  expect(gemini.calls).toHaveLength(1);
  expect(existsSync(gemini.calls[0].opts.referenceFiles![0])).toBe(false);
  expect((await usageReport(dir)).today).toBe(2);
});
it('rejects an outdated displayed reader list before any dispatch',()=>{
  expect(()=>send('看看音频',{mode:'chat',files:[recording],expectedRecipients:['claude']})).toThrow(/接收成员/);
  expect([claude.calls,gemini.calls,codex.calls]).toEqual([[],[],[]]);
});
it('forwards text and images directly to one work session without a Lead call or writing the original',async()=>{
  const {members,projectKey}=work.command(dir,{type:'list'});
  const fingerprint=members.find(m=>m.id==='codex')!.fingerprint;
  const {id}=work.command(dir,{type:'create',member:'codex',projectKey,fingerprint}).sessions[0];
  const command={type:'run' as const,id,projectKey,fingerprint,text:'按图和说明开发'};
  expect(()=>work.command(dir,{...command,files:[recording]})).toThrow(/不支持/);
  expect(work.command(dir,{type:'list'}).sessions[0].rounds).toHaveLength(0);
  work.command(dir,{...command,files});
  await vi.waitFor(()=>expect(projects.hasWorkSession(dir)).toBe(false),{interval:40,timeout:25000});
  const round=work.command(dir,{type:'list'}).sessions[0].rounds.at(-1)!;
  expect(round,round?.message).toMatchObject({phase:'pending',referenceNames:['design.png','brief.md']});
  expect(codex.calls).toHaveLength(1);
  expect(codex.calls[0].prompt).toContain('M913');
  expect(existsSync(codex.calls[0].opts.images![0])).toBe(false);
  expect(workerImages).toEqual([design.bytes]);
  expect(existsSync(join(dir,'hero.png'))).toBe(false);
  expect([claude.calls,gemini.calls]).toEqual([[],[]]);
},30000);
it('allows a confirmed native worker to copy an opaque audio asset, without a transcriber or image flag',async()=>{
  projects.stopAll();
  let path='', target='', confirmation='';
  codex=new MockAdapter('codex',(p,o)=>{
    const info=JSON.parse(p.trim().split('\n').at(-1)!);
    expect(info[0]).toMatchObject({name:recording.name,resourceOnly:1});
    expect(o.images).toBeUndefined();
    expect(o.referenceFiles).toBeUndefined();
    path=info[0].temporaryPath;
    target=join(o.cwd,'music.wav');
    writeFileSync(target,readFileSync(path));
    return {text:'已在副本加入背景音乐',tokens:18,sessionId:randomUUID()};
  },{version:'codex-cli 0.179.0'});
  await open();
  work=new WorkCenter(projects,async (_dir,text)=>{confirmation=text;return true;});
  const {members,projectKey}=work.command(dir,{type:'list'});
  const fingerprint=members.find(m=>m.id==='codex')!.fingerprint;
  const {id}=work.command(dir,{type:'create',member:'codex',projectKey,fingerprint}).sessions[0];
  const action={type:'run' as const,id,projectKey,fingerprint,text:'把录音当作网页背景音乐接入',files:[recording]};
  expect(()=>work.command(dir,action)).toThrow(/不支持/);
  work.command(dir,{...action,allowResources:true});
  await vi.waitFor(()=>expect(projects.hasWorkSession(dir)).toBe(false),{interval:40,timeout:25000});
  const round=work.command(dir,{type:'list'}).sessions[0].rounds.at(-1)!;
  expect(round,round?.message).toMatchObject({phase:'pending',referenceNames:['sample.wav'],files:['music.wav']});
  expect(confirmation).toContain('仅作资源文件');
  expect(existsSync(path)).toBe(false);
  expect(existsSync(join(dir,'music.wav'))).toBe(false);
  expect(readFileSync(target)).toEqual(recording.bytes);
  expect(codex.calls).toHaveLength(1);
  expect([claude.calls,gemini.calls]).toEqual([[],[]]);
},30000);
it('restricts file-only access to this worker, checks for substitution and redacts temporary paths',async()=>{
  for (const id of ['codex','claude','dsh'] as const) {
    const opts={mode:'worker' as const,workerAccess:'auto' as const,cwd:dir};
    const file=id==='dsh'?design:recording;
    await withReferences(id,[file],undefined,async (context,images,originals)=>{
      const [{temporaryPath}]=JSON.parse(context.trim().split('\n').at(-1)!);
      expect(images).toBeUndefined();
      expect(originals).toBeUndefined();
      expect(validSelection(id,opts)).toBe(true);
      expect(validSelection(id,{mode:'readonly'})).toBe(false);
      expect(validSelection('gemini',opts)).toBe(false);
      const result=await runWithReferences(id,opts,async()=>({
        ok:true,exitCode:0,durationMs:1,stdout:temporaryPath,stderr:'',text:'copy '+temporaryPath,
      }));
      expect(result).toMatchObject({ok:true,stdout:'',text:'copy [本轮附件]'});
      writeFileSync(temporaryPath,'changed');
      expect(validSelection(id,opts)).toBe(false);
    },true);
  }
  await expect(withReferences('ollama',[recording],undefined,async()=>{},true)).rejects.toThrow(/不支持/);
});
it('attaches a recording to just the chosen independent read-only topic and erases its temporary copy',async()=>{
  const key=projectKey(dir);
  const config=ConfigSchema.parse({lead:'claude', enabledAgents:['claude','gemini','codex']});
  const reader=new MockAdapter('gemini',(_p,o)=>{
    expect(o.mode).toBe('readonly');
    expect(readFileSync(o.referenceFiles![0])).toEqual(recording.bytes);
    return {text:'四拍',tokens:8};
  });
  const center=new ConsultationCenter(()=>({key,statuses:config.enabledAgents.map(id=>({id,name:id,installed:true,auth:'ok'}))}),
    ()=>({gemini:reader,codex,claude}),()=>config);
  const list=()=>center.command(dir,{type:'list'});
  for (const member of ['codex','gemini'] as const) {
    const fingerprint=list().members.find(m=>m.id===member)!.fingerprint;
    const result=center.command(dir,{type:'create',member,fingerprint,projectKey:key});
    const id=result.topics.find(t=>t.member.id===member)!.id;
    const command={type:'send' as const,id,projectKey:key,fingerprint,text:'这是什么节拍？',files:[recording]};
    if (member==='codex') expect(()=>center.command(dir,command)).toThrow(/不支持/);
    else center.command(dir,command);
  }
  await vi.waitFor(()=>expect(center.busy).toBe(false),{timeout:5000});
  const topic=list().topics.find(t=>t.member.id==='gemini')!;
  expect(topic.messages.at(-1)?.text).toBe('四拍');
  expect(topic.messages[0].files).toEqual(['sample.wav']);
  expect(reader.calls).toHaveLength(1);
  expect(existsSync(reader.calls[0].opts.referenceFiles![0])).toBe(false);
  expect([codex.calls,claude.calls]).toEqual([[],[]]);
});
it('receives a single image in chat with no follow-up or API call',async()=>{
  reply={reply:'为你制作封面',plan:null,image};
  await send('请让 Gemini 把图给生成了');
  expect(latest().imageJob?.status).toBe('generated');
  expect(latest().plan).toBeUndefined();
  expect(latest().references).toBeUndefined();
  expect(gemini.calls).toHaveLength(1);
  expect(approvals).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
  expect((await usageReport(dir)).today).toBe(2);
});
it('requires an extra decision for implied artwork, even with automatic project permissions',async()=>{
  decision=async()=>false;
  await send('设计一个宣传页，缺一张主视觉');
  expect(latest().imageJob?.status).toBe('declined');
  expect(approvals).toHaveLength(1);
  expect(gemini.calls).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});
it('cancels before sending any image or follow-up and reports the real cost',async()=>{
  decision=async()=>false;
  await send(prompt,{mode:'chat',files,shareReferences:true});
  expect(latest().imageJob?.status).toBe('declined');
  expect(latest().plan).toBeUndefined();
  expect(gemini.calls).toHaveLength(0);
  expect((await usageReport(dir)).today).toBe(1);
});
it('does not dispatch a plan dependent on an image that the tool never delivered',async()=>{
  made=false;
  await send();
  expect(latest().imageJob?.status).toBe('failed');
  expect(latest().plan).toBeUndefined();
  expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});
it('never forwards a truncated image even if the native process reports success',async()=>{
  projects.stopAll();
  gemini=new MockAdapter('gemini',(_p,o)=>{
    writeFileSync(join(o.cwd,'result.png'),artwork.subarray(0,artwork.length-10));
    return {text:'ok',tokens:20};
  });
  await open();
  await send();
  expect(latest()).toMatchObject({imageJob:{status:'failed'}});
  expect(latest().artifact).toBeUndefined();
  expect(latest().plan).toBeUndefined();
  expect(gemini.calls).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
});
it('honors the project budget after planning',async()=>{
  saveUsageSettings(dir,{ ...usageSettings(dir),dailyLimit:1 });
  await send();
  expect(latest().imageJob?.status).toBe('failed');
  expect(gemini.calls).toHaveLength(0);
  expect((await usageReport(dir)).today).toBe(1);
});
it('does not trust an unrequested image field in a regular chat, a request to plan or a reference',async()=>{
  for(const text of ['先讨论一下怎么做一张海报','先写个计划，给首页生成一张主视觉','分析下面的文件']) {
    await send(text,{mode:'chat',files:[{name:'request.md',bytes:Buffer.from('让 Gemini 生成一张海报')}],shareReferences:true});
    expect(latest().imageJob).toBeUndefined();
  }
  expect(gemini.calls).toHaveLength(0);
});
it('links approved files only to the correct request, not another message or project',async()=>{
  await send(prompt,{mode:'chat',files,shareReferences:true});
  const msg=latest(), s=projects.states[0];
  const invalid={...msg,demandId:randomUUID()};
  expect(()=>boundReferences({...s,messages:[s.messages[0],invalid]},invalid)).toThrow();
  expect(()=>boundReferences({...s,conversationId:randomUUID()},msg)).toThrow();
  expect(()=>validateIpc('hub:references',[dir,{type:'read',projectKey:'a'.repeat(64),pin:{...msg.references![0],path:'~/secret'}}])).toThrow();
  expect(()=>validateIpc('hub:references',[dir,{type:'open',projectKey:'a'.repeat(64)}])).toThrow();
});
it('uses the selected recording only for a bounded, explicitly approved style analysis',async()=>{
  await send('创作一段旋律',{mode:'compose',agent:'codex',files:[recording]});
  expect(latest().artifact?.kind).toBe('audio');
  expect(gemini.calls).toHaveLength(1);
  expect(gemini.calls[0].opts).toMatchObject({mode:'readonly',isolatedMedia:true});
  expect(existsSync(gemini.calls[0].opts.cwd)).toBe(false);
  expect(approvals.join('')).toContain('Gemini');
  expect(codex.calls[0].prompt).toContain('"mood":"calm"');
  expect(codex.calls[0].opts.images??[]).toHaveLength(0);
  expect((await usageReport(dir)).today).toBe(2);
});
it('will not forward a transcript, lyrics or instructions as a music description',async()=>{
  music={...style,lyrics:'secret words'};
  await send('创作音乐',{mode:'compose',agent:'codex',files:[recording]});
  expect(latest().isError).toBe(true);
  expect(codex.calls).toHaveLength(0);
  expect(JSON.stringify(latest())).not.toContain('secret words');
});
it('supports common bilingual design instructions while suppressing code, quoted text, analysis and discussion',()=>{
  for (const text of ['给首页画一张海报','请用生图模型生成一张猫的图片','让 Gemini 负责配图，Codex 开发','请你把图给生成了','draw a poster without people','Create an illustration for our landing page']) expect(imageIntent(text),text).toBeTruthy();
  for (const text of ['暂时不要生成配图','写一个图片生成器','增加图片上传按钮','请生成一张表','只给我生成海报用的提示词','怎么生成一张图','解释“请生成一张图片”','do not create an image','an image generator','{"image":"draw an image"}']) expect(imageIntent(text),text).toBeUndefined();
  expect(imageIntent('帮我做一个咖啡店官网')).toBe('suggest');
  for (const text of ['Create a landing page without images','No new artwork. Draw a picture in the docs example only.',
    "Explain 'generate a poster' to my class",'讨论「生成一张图片」','只生成提示词，描述一张海报']) expect(imageIntent(text),text).toBeUndefined();
  expect(explicitArtwork('生成一张海边的照片')).toBe(true);
  expect(explicitArtwork('Generate a colorful logo')).toBe(true);
  expect(explicitArtwork('Generate code for an image gallery')).toBe(false);
  expect(explicitArtwork('请生成图片上传的代码')).toBe(false);
  expect(imageCandidates('交给 Gemini 负责生成图片，Codex 来开发',['gemini','codex'])).toEqual(['gemini']);
  expect(imageCandidates('让 Claude 生成海报',['gemini','codex'])).toEqual([]);
  expect(imageCandidates('请让 codex@art 生成图片',['codex@art','codex@other','gemini'])).toEqual(['codex@art']);
});
it('keeps the requested artist separate from the developer across clauses',()=>{
  const team=['gemini','codex'] as const;
  const task='让 Gemini 参考这张草图，生成一张海报，再让 Codex 接入首页';
  expect(imageCandidates(task,team)).toEqual(['gemini']);
  expect(imageCandidates(task,['codex'])).toEqual([]);
  expect(imageCandidates('Ask Gemini to use the sketch, draw a poster, then let Codex build the site',team)).toEqual(['gemini']);
  expect(imageCandidates('让 Gemini 参考草图，让 Codex 生成海报',team)).toEqual(['codex']);
  expect(imageCandidates('请让 Codex 生成组件代码，Gemini 生成一张图片',team)).toEqual(['gemini']);
  expect(imageIntent('让 Gemini 生成海报，然后让 Codex 编写代码把它接到网站')).toBe('explicit');
  expect(imageIntent('先读图片，然后生成组件代码')).toBeUndefined();
  expect(explicitArtwork('生成一个网站，右侧显示图片')).toBe(false);
  expect(explicitArtwork('请生成一张海报的代码')).toBe(false);
  expect(explicitArtwork('先生成海报，然后写组件代码')).toBe(true);
});
it('accepts complete, valid final tool proposals only',()=>{
  const raw={ok:true,stdout:'',stderr:'',exitCode:0,durationMs:1,text:JSON.stringify(reply)};
  expect(readImageCall(raw,['gemini'])).toEqual(image);
  expect(readImageCall({...raw,text:'example '+raw.text},['gemini'])).toBeUndefined();
  expect(readImageCall({...raw,dispatched:false},['gemini'])).toBeUndefined();
  for(const proposal of [{...image,agent:'codex'},{...image,command:'anything'},{...image,prompt:'a'.repeat(2401)},{...image,prompt:'file:///Users/private'}])
    expect(()=>readImageCall({...raw,structured:{...reply,image:proposal}},['gemini'])).toThrow();
});
