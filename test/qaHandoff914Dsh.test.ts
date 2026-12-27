import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { basename, dirname, join } from 'node:path';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Hub, type Plan } from '../src/core/index.js';
import { usageReport } from '../src/core/usageStore.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { boundReferences, referenceDispatch } from '../desktop/electron/taskReferences.js';
import { findAsset } from '../desktop/electron/workspaces.js';
import type { ImageDecision } from '../desktop/electron/imageHandoff.js';
import type { CoordinationSetup } from '../desktop/src/shared/coordination.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

const text='让 Gemini 根据这两张图生成一张新横幅插画，然后由 DSH 开发网页，原样复制新图，不解析图片。';
const original={name:'old.png',bytes:readFileSync('desktop/public/mascots/gemini-idle.png')};
const other={name:'second.png',bytes:readFileSync('desktop/public/mascots/claude-idle.png')};
const fresh={name:'new.png',bytes:readFileSync('desktop/build/icon.png')};
const plan:Plan={goal:'潮汐站导航页',summary:'接入新图',tasks:[{
  agent:'dsh',type:'frontend',id:'site',title:'接入横幅',dependsOn:[],
  instructions:'把生成的横幅原样复制到候选并在首页引用。',acceptance:'首页使用本次原图。',
}]};
let dir:string,home:string,cid:string;
let sessions:ProjectSessions,work:WorkCenter,coordinator:LeadCoordinator;
let claude:MockAdapter,gemini:MockAdapter,dsh:MockAdapter;
let decision:ImageDecision,manual:boolean,generate:boolean,artistHook:()=>void;
let proposals:string[],confirmations:string[], extra:string[];
let sent:Buffer[],paths:string[],siblings:string[],artistRefs:Buffer[];
const last=()=>sessions.states[0].messages.at(-1)!;
const send=()=>sessions.chat(dir,text,undefined,cid,{mode:'chat',files:[original,other],shareReferences:true});
const idle=()=>vi.waitFor(()=>expect(work.isCoordinating(dir)).toBe(false),{timeout:40000,interval:50});
const setTeam=(enable:boolean)=>writeFileSync(join(home,'config.json'),JSON.stringify({
  lead:'claude',review:false,enabledAgents:enable?['claude','gemini','dsh']:['claude','gemini'],
}));
async function open() {
  sessions=new ProjectSessions(()=>{},p=>Hub.open(p,{adapters:{claude,gemini,dsh}}),
    async(_p,req)=>{extra.push('title' in req?req.title:req.kind);return false;});
  cid=(await sessions.open(dir)).workspace.state.conversationId;
  work=new WorkCenter(sessions,async(_p,detail)=>{extra.push(detail);return false;});
  sessions.coordinating=d=>work.isCoordinating(d);
  coordinator=new LeadCoordinator(sessions,work,async detail=>{confirmations.push(detail);return manual;});
  sessions.proposeHandoff=req=>coordinator.proposeImage(req,async(title,detail)=>{
    proposals.push([title,detail].join('\n'));
    return decision;
  });
}
beforeEach(async()=>{
  home=tempDir();
  vi.stubEnv('HOME',home);vi.stubEnv('USERPROFILE',home);vi.stubEnv('AGENT_HUB_HOME',home);
  vi.stubEnv('DSH_HOME',join(home,'dsh'));
  vi.stubEnv('GIT_CONFIG_GLOBAL',join(home,'gitconfig'));vi.stubEnv('GIT_CONFIG_NOSYSTEM','1');
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('No network in DSH QA');}));
  dir=makeRepo();
  setTeam(true); decision='develop'; manual=false; generate=true; artistHook=()=>{};
  sent=[];paths=[];siblings=[];artistRefs=[];proposals=[];confirmations=[];extra=[];
  claude=new MockAdapter('claude',()=>({structured:{
    reply:'生成横幅并交接',plan,image:{agent:'gemini',prompt:'黎明时的潮汐站，蓝色横幅。'},
  },tokens:13}));
  gemini=new MockAdapter('gemini',(_,o)=>{
    artistRefs=(o.images??[]).map(f=>readFileSync(f));
    if(generate)writeFileSync(join(o.cwd,'result.png'),fresh.bytes);
    artistHook();
    return {text:'横幅',tokens:11};
  });
  dsh=new MockAdapter('dsh',(prompt,o)=>{
    const refs=JSON.parse(prompt.trim().split('\n').at(-1)!) as {temporaryPath?:string}[];
    paths=refs.flatMap(r=>r.temporaryPath?[r.temporaryPath]:[]);
    sent=paths.map(f=>readFileSync(f));
    siblings=paths[0]?readdirSync(dirname(paths[0])):[];
    writeFileSync(join(o.cwd,'banner.png'),sent[0]??'');
    writeFileSync(join(o.cwd,'index.html'),'<img src="banner.png" alt="海滨">');
    return {text:'已按原件复制',sessionId:'session-handoff-914',tokens:23};
  },{version:'0.3.0-rc.4'});
  await open();
});
afterEach(async()=>{
  work.stopAllCoordinations();sessions.stopAll();await idle();
  vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();
  for(const folder of [dir,home])rmSync(folder,{recursive:true,force:true,maxRetries:3});
});

function expectPermission(detail:string){
  expect(detail).toContain('DeepSeek Harness');
  expect(detail).toContain('仅作资源文件');
  expect(detail).toContain('不按多模态输入解析');
  const omitted=detail.split('未转交的格式').at(-1);
  expect(detail).toContain('未转交的格式');
  expect(omitted).toContain(original.name);
  expect(omitted).toContain(other.name);
}

async function expectOnlyFresh(){
  expect(extra).toEqual([]);
  expect(claude.calls).toHaveLength(1);expect(gemini.calls).toHaveLength(1);
  expect(artistRefs).toEqual([original.bytes,other.bytes]);
  expect(dsh.calls,last().imageJob?.reason).toHaveLength(1);
  const {opts,prompt}=dsh.calls[0];
  expect(opts.images).toBeUndefined();
  expect(opts.referenceFiles).toBeUndefined();
  expect(prompt).toContain('仅供原样复制');
  expect(prompt).not.toContain(original.name);
  expect(prompt).not.toContain(other.name);
  const entries=JSON.parse(prompt.trim().split('\n').at(-1)!);
  expect(entries).toEqual([{name:last().artifact!.name,temporaryPath:paths[0],resourceOnly:1}]);
  expect(siblings).toEqual([basename(paths[0])]);
  expect(sent).toEqual([fresh.bytes]);
  expect(existsSync(paths[0])).toBe(false);
  expect(existsSync(join(dir,'banner.png'))).toBe(false);
  const record=await work.coordinationStatus(dir,last().coordinationId!);
  expect(record.phase,record.tasks[0]?.message).toBe('completed');
  expect(record.tasks[0].round?.referenceNames).toEqual([last().artifact!.name]);
  expect(record.tasks[0].round?.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({name:'新图原件',state:'passed'}),
  ]));
  expect((await usageReport(dir,'month')).records).toHaveLength(3);
}

it('authorizes a file-only DSH recipient once, staging just the new file without model image inputs',async()=>{
  expect(work.command(dir,{type:'list'}).members.find(m=>m.id==='dsh')?.images).toBe(false);
  await send();await idle();
  expect(proposals,last().content).toHaveLength(1);
  expectPermission(proposals[0]);
  expect(confirmations).toEqual([]);
  await expectOnlyFresh();
},60000);

it('requires fresh consent specific to the restored DSH resource after a failed generation and restart',async()=>{
  generate=false;
  await send();await idle();
  expect(last().imageJob?.flow?.state).toBe('waiting');
  const mid=last().id;
  await open();
  await sessions.recoverImagePlan(dir,cid,mid,fresh);
  const setup=await coordinator.handle(dir,cid,mid,{type:'prepare'}) as CoordinationSetup;
  const submit=()=>coordinator.handle(dir,cid,mid,{type:'start',revision:setup.revision,choice:setup.suggested});
  await expect(submit()).rejects.toThrow(/取消/);
  expect(confirmations).toHaveLength(1);
  expectPermission(confirmations[0]);
  expect(confirmations[0]).toContain(last().artifact!.name);
  expect(dsh.calls).toHaveLength(0);
  expect(last().planDecision).toBe('pending');
  manual=true;await submit();await idle();
  expect(confirmations).toHaveLength(2);
  expectPermission(confirmations[1]);
  await expectOnlyFresh();
},60000);

it('does not convert image-only authorization into a DSH file transfer',async()=>{
  decision='image';
  await send();await idle();await open();
  expect(last()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(dsh.calls).toHaveLength(0);
  expect(proposals).toHaveLength(1);
  expect(confirmations).toHaveLength(0);
});

it('blocks DSH when it was disabled while Gemini ran',async()=>{
  artistHook=()=>setTeam(false);
  await send();await idle();
  expect(proposals).toHaveLength(1);
  expect(gemini.calls).toHaveLength(1);
  expect(dsh.calls).toHaveLength(0);
  expect(last()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
});

it('blocks a replaced primary file after consent, without falling back to the old PNGs',async()=>{
  const originalOffer=sessions.proposeHandoff!;
  sessions.proposeHandoff=async req=>{
    const approval=await originalOffer(req);
    const start=approval?.start;
    return start?{...approval!,start:async m=>{
      writeFileSync(findAsset(sessions.states[0],m.artifact!.id).path,original.bytes);
      await start(m);
    }}:approval;
  };
  await send();await idle();
  expect(proposals).toHaveLength(1);
  expect(gemini.calls).toHaveLength(1);
  expect(dsh.calls).toHaveLength(0);
  expect((await usageReport(dir,'month')).records).toHaveLength(2);
},60000);

it('keeps supported text separate from the file-only image and skips both old pictures',async()=>{
  const brief={name:'brief.txt',bytes:Buffer.from('Neutral tide brief Q914')};
  await sessions.chat(dir,text,undefined,cid,{mode:'chat',files:[original,brief,other],shareReferences:true});
  await idle();
  expect(proposals).toHaveLength(1);
  expectPermission(proposals[0]);
  expect(proposals[0]).toContain(brief.name);
  expect(dsh.calls).toHaveLength(1);
  const {opts,prompt}=dsh.calls[0];
  expect(opts.images).toBeUndefined();
  expect(opts.referenceFiles).toBeUndefined();
  expect(JSON.parse(prompt.trim().split('\n').at(-1)!)).toEqual([
    {name:last().artifact!.name,temporaryPath:paths[0],resourceOnly:1},
    {name:brief.name,text:brief.bytes.toString()},
  ]);
  expect(siblings).toEqual([basename(paths[0])]);
  expect(sent).toEqual([fresh.bytes]);
  expect(existsSync(paths[0])).toBe(false);
},60000);

it('does not extend the one-file capability to a second role, backup, alias or implicit reader',async()=>{
  await send();await idle();
  const {grant}=await work.coordinationStatus(dir,last().coordinationId!);
  const pins=boundReferences(sessions.states[0],last());
  const signal=new AbortController().signal;
  const dshMember=work.command(dir,{type:'list'}).members.find(m=>m.id==='dsh')!;
  expect(pins).toHaveLength(3);
  expect(await referenceDispatch(dir,grant,pins)!('dsh',signal)).toEqual([]);
  const authorized=referenceDispatch(dir,grant,pins,'dsh')!;
  expect(()=>authorized('dsh@another',signal)).toThrow();
  expect(()=>authorized('claude',signal)).toThrow();
  const second={...grant,tasks:[grant.tasks[0],{...grant.tasks[0],taskId:'another'}]};
  expect(()=>referenceDispatch(dir,second,pins,'dsh')!('dsh',signal)).toThrow();
  const backup={...grant,backupMembers:[dshMember]};
  expect(()=>referenceDispatch(dir,backup,pins,'dsh')!('dsh',signal)).toThrow();
  expect(dsh.calls).toHaveLength(1);
},60000);
