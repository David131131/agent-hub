import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Hub, type Plan } from '../src/core/index.js';
import { withImage } from '../src/core/nativeMedia/index.js';
import { dailyBudget, saveUsageSettings, usageReport, usageSettings } from '../src/core/usageStore.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import type { ImageApproval, ImageDecision } from '../desktop/electron/imageHandoff.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { findAsset, loadWorkspace, saveWorkspace } from '../desktop/electron/workspaces.js';
import { boundReferences } from '../desktop/electron/taskReferences.js';
import type { CoordinationSetup } from '../desktop/src/shared/coordination.js';
import type { ChatMessage } from '../desktop/src/shared/types.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

const original = {name:'reef.png', bytes: readFileSync('desktop/public/mascots/gemini-idle.png')};
const output = {name:'cover.png', bytes: readFileSync('desktop/build/icon.png')};
const text = '让 Gemini 参考这张图生成一张新封面插画，然后只交给 Codex 开发网站。';
const plan: Plan = {goal:'制作潮汐简报网页', summary:'显示新封面', tasks:[{
  id:'cover', title:'潮汐简报', type:'frontend', agent:'codex', dependsOn:[],
  instructions:'用本轮新图制作简报网页，保留说明文字。', acceptance:'新图可打开。',
}]};
let home: string, dir: string, cid: string;
let projects: ProjectSessions, center: WorkCenter, coordinator: LeadCoordinator;
let claude: MockAdapter, gemini: MockAdapter, codex: MockAdapter;
let propose: Plan | null, decision: ImageDecision, confirmCount: number, extraConfirm: number;
let beforeConfirm: () => void, duringArtist: () => void, beforeStart: (m: ChatMessage) => Promise<void>;
let savedStart: ImageApproval['start'];
let finish: 'ok' | 'capacity' | 'missing' | 'denied' | 'timeout';
let received: Buffer[];
const last = () => projects.states[0].messages.at(-1)!;
const receipt = () => projects.states[0].messages.filter(m=>m.imageJob).at(-1)!;
const send = (input=text, share=true) => projects.chat(dir,input,undefined,cid,{mode:'chat',files:[original],shareReferences:share});
const idle = () => vi.waitFor(()=>expect(center.isCoordinating(dir)).toBe(false),{timeout:40000,interval:50});
const restore = (id=receipt().id) => projects.recoverImagePlan(dir,cid,id,output);
const limit = (dailyLimit:number) => saveUsageSettings(dir,{...usageSettings(dir),dailyLimit});
const config = (overrides: object={}) => writeFileSync(join(home,'config.json'), JSON.stringify({
  lead:'claude',review:false,enabledAgents:['claude','gemini','codex'],...overrides,
}));
async function reopen() {
  projects = new ProjectSessions(()=>{},path=>Hub.open(path,{adapters:{claude,gemini,codex}}),
    async()=>{ extraConfirm++; return true; });
  cid = (await projects.open(dir)).workspace.state.conversationId;
  center = new WorkCenter(projects,async()=>{ extraConfirm++; return true; });
  projects.coordinating = d => center.isCoordinating(d);
  coordinator = new LeadCoordinator(projects,center,async()=>{ extraConfirm++; return true; });
  projects.proposeHandoff = async req => {
    const approval = await coordinator.proposeImage(req,async()=>{
      confirmCount++;
      beforeConfirm();
      return decision;
    });
    const start=approval?.start;
    if (!start) return approval;
    savedStart=start;
    return {...approval,start:async m=>{await beforeStart(m);await start(m);}};
  };
}
beforeEach(async()=>{
  home=tempDir();
  vi.stubEnv('HOME',home);
  vi.stubEnv('USERPROFILE',home);
  vi.stubEnv('GIT_CONFIG_GLOBAL',join(home,'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM','1');
  vi.stubEnv('AGENT_HUB_HOME',home);
  vi.stubEnv('CODEX_HOME',join(home,'codex'));
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('No network in handoff QA');}));
  dir=makeRepo();
  config();
  propose=plan; decision='develop'; finish='ok'; confirmCount=0; extraConfirm=0; received=[];
  beforeConfirm=()=>{}; duringArtist=()=>{}; beforeStart=async()=>{}; savedStart=undefined;
  claude=new MockAdapter('claude',()=>({structured:{
    reply:'先生成插画',plan:propose,image:{agent:'gemini',prompt:'晨曦下的潮汐池，蓝紫色调。'},
  },tokens:7}));
  gemini=new MockAdapter('gemini',(_,opts)=>withImage('gemini',opts,async o=>{
    const file=join(o.cwd,'result.png');
    if(finish!=='missing')writeFileSync(file,output.bytes);
    duringArtist();
    const ok=finish==='ok'||finish==='missing';
    return {ok,text:'图片',stdout:'',stderr:'',exitCode:ok?0:1,durationMs:1,tokens:17,
      error:finish==='capacity'?'503 no capacity':finish==='denied'?'403 permission denied':
        finish==='timeout'?'deadline exceeded':undefined};
  }));
  codex=new MockAdapter('codex',(_,opts)=>{
    received=(opts.images??[]).map(name=>readFileSync(name));
    writeFileSync(join(opts.cwd,'cover.png'),received[0]??'');
    writeFileSync(join(opts.cwd,'index.html'),'<p>潮汐简报</p><img src="cover.png">');
    return {text:'已加入封面',sessionId:randomUUID(),tokens:19};
  },{version:'codex-cli 0.179.0'});
  await reopen();
});
afterEach(async()=>{
  center.stopAllCoordinations();projects.stopAll();
  await idle();
  vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();
  for(const d of [dir,home])rmSync(d,{recursive:true,force:true,maxRetries:3});
});

it('does not offer an automatic developer for an image-only reply explicitly excluding development',async()=>{
  propose=null; decision='image';
  await send('让 Gemini 生成一张新封面插画，然后先别让 Codex 开发网站。');
  expect(receipt()?.imageJob?.status).toBe('generated');
  expect(codex.calls).toHaveLength(0);
  expect(receipt().plan).toBeUndefined();
  expect(confirmCount).toBe(0);
});

it.each(['capacity','timeout'] as const)('delivers only the fresh file after late %s and counts the failed request once',async terminal=>{
  finish=terminal;
  await send(text,false);
  await idle();
  expect(receipt().imageJob).toMatchObject({status:'generated',flow:{
    state:'ready',evidence:'workspace',finish:terminal==='capacity'?'late-failure':'timeout',
  }});
  expect(claude.calls).toHaveLength(1);expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(1);expect(received).toEqual([output.bytes]);
  const records=(await usageReport(dir,'month')).records;
  expect(records).toHaveLength(3);
  expect(records.find(r=>r.agent==='gemini')).toMatchObject({tokens:17,result:'failed'});
  expect(confirmCount).toBe(1);expect(extraConfirm).toBe(0);
},60000);

it('never dispatches a developer after the artist denied permission, even with a complete output',async()=>{
  finish='denied';await send();
  expect(receipt()).toMatchObject({imageJob:{status:'failed',flow:{state:'waiting'}}});
  expect(receipt().artifact).toBeUndefined();
  expect(codex.calls).toHaveLength(0);
  await reopen();
  expect(receipt().plan).toBeUndefined();
  expect(gemini.calls).toHaveLength(1);
});

it('prefers cancellation during consent to the late positive answer',async()=>{
  beforeConfirm=()=>projects.stopAll();
  await send();
  expect(confirmCount).toBe(1);
  expect(gemini.calls).toHaveLength(0);expect(codex.calls).toHaveLength(0);
  expect(receipt()).toBeUndefined();
  expect(savedStart).toBeUndefined();
});

it('cancel after output invalidates the old approval across recovery and restart',async()=>{
  duringArtist=()=>projects.stopAll();
  await send();
  expect(gemini.calls).toHaveLength(1);expect(codex.calls).toHaveLength(0);
  expect(receipt()).toMatchObject({imageJob:{status:'failed',flow:{state:'waiting'}}});
  await reopen();
  await restore();
  expect(receipt().planDecision).toBe('pending');
  expect(savedStart).toBeTypeOf('function');
  await expect(savedStart!(receipt())).rejects.toThrow();
  expect(codex.calls).toHaveLength(0);
  expect(gemini.calls).toHaveLength(1);
});

it('does not inherit a stale consent when a member changed between generation and dispatch',async()=>{
  duringArtist=()=>config({agents:{codex:{model:'gpt-5.4'}}});
  await send();await idle();
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(codex.calls).toHaveLength(0);
  expect(receipt().artifact).toBeDefined();
  await expect(savedStart!(receipt())).rejects.toThrow();
});

it('rechecks the current permission before accepting the saved consent',async()=>{
  const mode=projects.states[0].permissionMode;
  beforeStart=async()=>projects.setPermissionMode(dir,mode==='ask'?'auto':'ask');
  await send();await idle();
  expect(projects.states[0].permissionMode).not.toBe(mode);
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(codex.calls).toHaveLength(0);
});

it('rejects a newly committed project with a clean checkout during generation',async()=>{
  duringArtist=()=>{
    writeFileSync(join(dir,'README.md'),'new');
    git(dir,'add','README.md');git(dir,'commit','-m','user update');
  };
  await send();await idle();
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(codex.calls).toHaveLength(0);
  expect(readFileSync(join(dir,'README.md'),'utf8')).toBe('new');
});

it('does not dispatch after the two planning requests consume the revised daily limit',async()=>{
  limit(5);
  duringArtist=()=>limit(2);
  await send();await idle();
  expect(confirmCount).toBe(1);
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(dailyBudget(dir).remaining).toBe(0);
  expect(codex.calls).toHaveLength(0);
  expect((await usageReport(dir,'month')).records).toHaveLength(2);
});

it('limits development to one call when the image leaves only one daily slot',async()=>{
  limit(3);
  await send();await idle();
  expect(confirmCount).toBe(1);
  expect(codex.calls).toHaveLength(1);
  const record=await center.coordinationStatus(dir,receipt().coordinationId!);
  expect(record.grant.callLimit).toBe(1);
  expect(dailyBudget(dir).remaining).toBe(0);
  expect((await usageReport(dir,'month')).records).toHaveLength(3);
},60000);


it('honors stop-all while the post-generation authorization is still rechecking the route',async()=>{
  let stopped=false;
  const getRouting=projects.getRouting.bind(projects);
  vi.spyOn(projects,'getRouting').mockImplementation(async d=>{
    const route=await getRouting(d);
    if(!stopped && last().imageJob?.flow?.state==='ready') {
      stopped=true;
      center.stopAllCoordinations();
      projects.stopAll();
    }
    return route;
  });
  await send();
  await idle();
  expect(stopped).toBe(true);
  expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(0);
  expect(receipt().planDecision).toBe('pending');
  expect(receipt().coordinationId).toBeUndefined();
},60000);

it('requires the same bytes after a reference was sealed during planning',async()=>{
  duringArtist=()=>{
    const file=projects.states[0].messages.at(-1)!.files![0];
    const changed=Buffer.from(original.bytes);
    changed[changed.length-1]^=1;
    writeFileSync(findAsset(projects.states[0],file.id).path,changed);
  };
  await send();
  await idle();
  expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(0);
  if(receipt().coordinationId){
    const record=await center.coordinationStatus(dir,receipt().coordinationId!);
    expect(record.phase).not.toBe('completed');
  }
},60000);

it('preserves demand identity after a failed image and an intervening unrelated conversation turn',async()=>{
  finish='missing';await send();
  const source=receipt();
  const firstUser=projects.states[0].messages[0];
  finish='ok';decision='image';
  await send(text.replace('封面','山川图'),false);
  const newer=receipt();
  await reopen();
  await restore(source.id);
  const messages=projects.states[0].messages;
  const recovered=messages.find(m=>m.id===source.id)!;
  expect(recovered.imageJob?.flow?.state).toBe('recovered');
  expect(recovered.demandId).toBe(firstUser.demandId);
  expect(recovered.demandId).not.toBe(newer.demandId);
  expect(last().id).toBe(newer.id);
  expect(boundReferences(projects.states[0],recovered).map(ref=>ref.id)).toEqual([
    recovered.artifact!.id, firstUser.files![0].id,
  ]);
  expect(boundReferences(projects.states[0],last()).map(ref=>ref.id)).toEqual([newer.artifact!.id]);
  expect(codex.calls).toHaveLength(0);
});

it.each(['member','task','prompt','reference'] as const)('refuses recovery after a changed %s on disk',async change=>{
  finish='missing';await send();
  const data=loadWorkspace(dir)!;
  const mid=receipt().id;
  if(change==='member')config({agents:{gemini:{model:'gemini-helium-low'}}});
  if(change==='task') data.messages.at(-1)!.pendingImage!.plan.tasks[0].instructions='another request';
  if(change==='prompt') data.messages[0].content='an unrelated question';
  if(change==='reference') data.messages.at(-1)!.pendingImage!.references=[];
  saveWorkspace(dir,data);
  await reopen();
  await expect(restore(mid)).rejects.toThrow();
  expect(receipt().plan).toBeUndefined();
  expect(claude.calls).toHaveLength(1);
  expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(0);
});

it('rejects replay after a byte-for-byte project replacement at the same path',async()=>{
  finish='missing';await send();
  const id=receipt().id;
  const previous=dir+'-moved';
  renameSync(dir,previous);
  try {
    cpSync(previous,dir,{recursive:true});
    await expect(restore(id)).rejects.toThrow();
    expect(loadWorkspace(dir)).toBeNull();
    expect(codex.calls).toHaveLength(0);
  } finally {
    rmSync(dir,{recursive:true,force:true});
    renameSync(previous,dir);
  }
});

it('checks consent expiry without moving the test clock for Git or the mock provider',async()=>{
  let clock:ReturnType<typeof vi.spyOn>|undefined;
  beforeStart=async()=>{
    const real=Date.now();
    clock=vi.spyOn(Date,'now').mockReturnValue(real+31*60*1000);
  };
  try {await send();} finally {clock?.mockRestore();}
  await idle();
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(codex.calls).toHaveLength(0);
});


it('keeps the disk checkpoint recoverable when a running process is interrupted without a final receipt',async()=>{
  let checkpoint:ReturnType<typeof loadWorkspace>=null;
  duringArtist=()=>{checkpoint=loadWorkspace(dir);};
  finish='missing';
  await send();
  if(!checkpoint)throw Error('Artist did not see a durable plan');
  saveWorkspace(dir,checkpoint);
  await reopen();
  expect(receipt().imageJob?.flow).toMatchObject({state:'waiting'});
  expect(receipt().imageJob?.flow?.authorizedAt).toBeUndefined();
  expect(receipt().plan).toBeUndefined();
  await restore();
  expect(receipt().planDecision).toBe('pending');
  expect(gemini.calls).toHaveLength(1);
  expect(codex.calls).toHaveLength(0);
  await reopen();
  expect(receipt().planDecision).toBe('pending');
  expect(boundReferences(projects.states[0],receipt()).map(r=>r.id)).toEqual([
    receipt().artifact!.id,projects.states[0].messages[0].files![0].id,
  ]);
});

it('rejects simultaneous and later repeated development after manual recovery',async()=>{
  finish='missing';await send();await reopen();
  const mid=receipt().id;
  await restore(mid);
  const setup=await coordinator.handle(dir,cid,mid,{type:'prepare'}) as CoordinationSetup;
  const submit=()=>coordinator.handle(dir,cid,mid,{type:'start',revision:setup.revision,choice:setup.suggested});
  const first=await Promise.allSettled([submit(),submit()]);
  await idle();
  expect(first.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  expect(codex.calls).toHaveLength(1);
  expect(received).toEqual([output.bytes,original.bytes]);
  await reopen();
  await expect(submit()).rejects.toThrow();
  await expect(restore(mid)).rejects.toThrow();
  expect(codex.calls).toHaveLength(1);
  expect((await usageReport(dir,'month')).records).toHaveLength(3);
},60000);

it('keeps a discarded plan inert even when the image callback returns later',async()=>{
  beforeStart=async m=>projects.action(dir,{type:'cancel-plan',messageId:m.id});
  await send();await idle();
  expect(receipt()).toMatchObject({planDecision:'cancelled',imageJob:{status:'generated'}});
  expect(codex.calls).toHaveLength(0);
  await reopen();
  await expect(restore()).rejects.toThrow();
  await expect(coordinator.handle(dir,cid,receipt().id,{type:'prepare'})).rejects.toThrow();
});

it('does not attach the image to a different chat when the user switches away before handoff',async()=>{
  beforeStart=async()=>projects.action(dir,{type:'reset',from:cid});
  await send();await idle();
  const current=projects.states[0].conversationId;
  expect(current).not.toBe(cid);
  expect(receipt()).toBeUndefined();
  expect(codex.calls).toHaveLength(0);
  projects.action(dir,{type:'switch-conversation',id:cid,from:current});
  expect(receipt()).toMatchObject({planDecision:'pending',imageJob:{status:'generated'}});
  expect(receipt().coordinationId).toBeUndefined();
  await expect(savedStart!(receipt())).rejects.toThrow();
});

it('rechecks the original image when importing a manual replacement',async()=>{
  finish='missing';await send();
  const file=projects.states[0].messages[0].files![0];
  const modified=Buffer.from(original.bytes);
  modified[modified.length-1]^=1;
  writeFileSync(findAsset(projects.states[0],file.id).path,modified);
  await reopen();
  await expect(restore()).rejects.toThrow();
  expect(receipt().imageJob?.flow?.state).toBe('waiting');
  expect(codex.calls).toHaveLength(0);
});

it('does not reuse the previous reference when the artist only copies its input',async()=>{
  const artist=gemini.run.bind(gemini);
  vi.spyOn(gemini,'run').mockImplementation(async(prompt,opts)=>{
    const result=await artist(prompt,opts);
    writeFileSync(join(opts.cwd,'result.png'),original.bytes);
    return result;
  });
  await send();await idle();
  expect(receipt().imageJob?.status).toBe('failed');
  expect(receipt().artifact).toBeUndefined();
  expect(codex.calls).toHaveLength(0);
});

it('cannot consume an automatic handoff twice even if both starts race',async()=>{
  let duplicate:Promise<void>|undefined;
  beforeStart=async m=>{duplicate=savedStart!(m);};
  await send();await duplicate;await idle();
  expect(receipt().planDecision).toBe('executed');
  expect(codex.calls).toHaveLength(1);
  expect((await usageReport(dir,'month')).records).toHaveLength(3);
  await expect(savedStart!(receipt())).rejects.toThrow();
},60000);
