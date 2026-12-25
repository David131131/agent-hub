import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CodexAdapter, ConfigSchema} from '../src/core/index.js';
import {saveUsageSettings, usageReport} from '../src/core/usageStore.js';
import {ConsultationCenter} from '../desktop/electron/consultations.js';
import {workspacePaths} from '../desktop/electron/workspaces.js';
import {projectKey} from '../src/core/projectIdentity.js';
import {fakeBin,tempDir} from './helpers.js';
import type {ConsultationCommand,ConsultationTopic} from '../desktop/src/shared/consultations.js';

let home:string;
beforeEach(()=>{
 home=realpathSync(tempDir('consult96-'));
 vi.stubEnv('AGENT_HUB_HOME',join(home,'data'));
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})});
const mac = it.runIf(process.platform==='darwin');
function setup(){
 const dir=join(home,'repo');mkdirSync(dir);
 let version='codex-cli 0.179.0';
 const key=projectKey(dir), thread=randomUUID(), trace=join(home,'trace');
 const bin=fakeBin(home,'fake-codex',[
  "const args=process.argv.slice(2);const fs=require('node:fs');",
  "const prompt=args.at(-1)==='-'?fs.readFileSync(0,'utf8'):args.at(-1);",
  "fs.appendFileSync("+JSON.stringify(trace)+",JSON.stringify({prompt,args})+'\\n');",
  "const resume=args.includes('resume');",
  "if(args[args.indexOf('--sandbox')+1]!=='read-only')process.exit(1);",
  "const id=prompt.endsWith('wrong')?'"+randomUUID()+"':'"+thread+"';",
  "console.log(JSON.stringify({type:'thread.started',thread_id:id}));",
  "console.log(JSON.stringify({type:'turn.started'}));",
  "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:resume?300:100,output_tokens:resume?24:8,cached_input_tokens:resume?80:20}}));",
  "fs.writeFileSync(args[args.indexOf('-o')+1],'answer');",
 ].join('\n'));
 const config=ConfigSchema.parse({enabledAgents:['codex'],lead:'codex',reviewer:'codex'});
 const client = new CodexAdapter({...config.agents.codex,bin});
 const fresh=()=>new ConsultationCenter(()=>({key,statuses:[{id:'codex',name:'Codex',auth:'ok',version,installed:true}]}),
   ()=>({codex:client}),()=>config);
 let center=fresh();
 const list=()=>center.command(dir,{type:'list'});
 const member=list().members[0];
 const create=()=>center.command(dir,{type:'create',projectKey:key,member:'codex',fingerprint:member.fingerprint}).topics[0];
 const commands=(t:ConsultationTopic)=>({projectKey:key,id:t.id,fingerprint:member.fingerprint,type:'send' as const,text:'first',after:t.messages.at(-1)?.id??null});
 async function send(t:ConsultationTopic,context:Extract<ConsultationCommand,{type:'send'}>['context'],text:string) {
   center.command(dir,{...commands(t),text,context});
   await vi.waitFor(()=>expect(center.busy).toBe(false),{timeout:6000});
   return list().topics.find(row=>row.id===t.id)!;
 }
 return {member,dir,thread,list,create,commands,send,
   log:()=>readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s)),
   invoke:(input:object)=>center.command(dir,input as ConsultationCommand),restart:()=>{center=fresh()},change:()=>{version='0.180.0'}};
}

it('sends only the current question on request and rejects stale drafts and renderer thread IDs',async()=>{
 const x=setup();const t=x.create();
 const sent=await x.send(t,'recent','earlier');
 expect(()=>x.invoke({...x.commands(t),context:'current'})).toThrow();
 expect(()=>x.invoke({...x.commands(sent),resumeId:x.thread})).toThrow();
 await x.send(sent,'current','new question');
 expect(x.log()[1].prompt).not.toContain('earlier');
 expect(x.log()[1].prompt).not.toContain('answer');
 expect(x.log()[1].args).not.toContain('resume');
 expect((await usageReport(x.dir)).today).toBe(2);
});
mac('resumes only its own native discussion across restart and counts only new tokens',async()=>{
 const x=setup();expect(x.member.canStartNative).toBe(true);
 const first=await x.send(x.create(),'native','first');
 expect(first).toMatchObject({nativeReady:true,calls:1,tokens:108});
 expect(JSON.stringify(x.list())).not.toContain(x.thread);
 x.restart();
 const continued=await x.send(x.list().topics[0],'resume','second');
 expect(continued.tokens).toBe(324);
 expect(continued.messages.at(-1)).toMatchObject({tokens:216,usage:{input:200,output:16,cacheRead:60,context:'native'}});
 expect(x.log()[1].prompt).not.toContain('first');
 expect(x.log()[1].args).toContain(x.thread);
 const records=(await usageReport(x.dir)).records;
 expect(records).toMatchObject([{tokens:108,continuation:'fresh'},{tokens:216,continuation:'native',contextChars:{summary:0}}]);
 const t=await x.send(continued,'recent','third');
 expect(x.log()[2].prompt).toContain('second');
 expect(x.log()[2].args).not.toContain(x.thread);
 expect(t.nativeReady).toBeUndefined();
});
mac('prevents reuse across topics, after a version change or with a mismatched reply',async()=>{
 const x=setup();
 const first=await x.send(x.create(),'native','first');
 const second=x.create();
 expect(()=>x.invoke({...x.commands(second),context:'resume'})).toThrow();
 const failed=await x.send(first,'resume','wrong');
 expect(failed.phase).toBe('failed');
 expect(failed.nativeReady).not.toBe(true);
 expect(x.log().length).toBe(2);
 const next=await x.send(second,'native','first');
 x.change();
 expect(()=>x.invoke({...x.commands(next),context:'resume'})).toThrow();
 expect(x.log().length).toBe(3);
});
mac('never reuses a copied raw thread on another topic or charges a rejected request',async()=>{
 const x=setup();
 const first=await x.send(x.create(),'native','first');
 saveUsageSettings(x.dir,{dailyLimit:1,mode:'balanced'});
 expect(()=>x.invoke({...x.commands(first),context:'resume'})).toThrow();
 expect(x.list().topics[0].nativeReady).toBe(true);
 const folder=workspacePaths(x.dir).consultations;
 const record=JSON.parse(readFileSync(join(folder,first.id+'.json'),'utf8'));
 record.topic.id=randomUUID();
 writeFileSync(join(folder,record.topic.id+'.json'),JSON.stringify(record));
 x.restart();
 expect(x.list().topics.find(t=>t.id===record.topic.id)?.nativeReady).toBe(false);
 saveUsageSettings(x.dir,{dailyLimit:2,mode:'balanced'});
 expect(()=>x.invoke({...x.commands(record.topic),context:'resume'})).toThrow();
 expect(x.log().length).toBe(1);
});

mac('warns on an unreadable binding and allows an explicit fresh question without borrowing the old thread', async () => {
  const x = setup();
  const first = await x.send(x.create(), 'native', 'first');
  const path = join(workspacePaths(x.dir).consultations, first.id + '.json');
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.codex = { version: 'broken' };
  writeFileSync(path, JSON.stringify(record));
  x.restart();
  const current = x.list().topics[0];
  expect(current.nativeReady).toBe(false);
  expect(() => x.invoke({ ...x.commands(current), context: 'resume' })).toThrow();
  expect(() => x.invoke({ ...x.commands(current), context: 'native' })).toThrow();
  const fresh = await x.send(current, 'current', 'new question');
  expect(fresh.nativeReady).toBeUndefined();
  expect(x.log()).toHaveLength(2);
  expect(x.log()[1].args).not.toContain(x.thread);
});
