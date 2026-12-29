import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { projectKey } from '../src/core/projectIdentity.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { projectAttention } from '../desktop/src/components/projectAttention.js';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import { WorkspaceIndex } from '../desktop/electron/workspaceSearch.js';
import type { ProjectEntry } from '../desktop/src/shared/types.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { attentionRows } from '../desktop/src/components/consultations/followUps.js';
import { inputSeries } from '../desktop/src/components/briefs/inputSeries.js';
import { inputTrend } from '../desktop/src/components/workSessions/inputTrend.js';
import { tempDir } from './helpers.js';

let root:string;
beforeEach(()=>{
  root=tempDir();
  vi.stubEnv('AGENT_HUB_HOME',join(root,'hub'));
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});});

function project(name:string):ProjectEntry {
  const path=join(root,name);
  mkdirSync(path);
  return {path,name,projectKey:projectKey(path),isGit:false,hasLocalConfig:false,hasProjectMd:false,runCount:0,source:'recent'};
}
function put(path:string,record:unknown) {
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(record));
}
function chat(conversationId:string,content:string,index=1) {
  return {conversationId,conversationTitle:'Search sample '+index,liveTasks:[],runWarnings:[],messages:[
    {id:'anchor-'+index,role:'user',content,timestamp:new Date(index*1000).toISOString()}]};
}

it('offers one verified attention target per project without messages, drafts, running or queued requests',async()=>{
  const first=project('one'),second={...project('two'),name:first.name}, third=project('three');
  const entries=[first,second,third];
  const ids=[randomUUID(),randomUUID(),randomUUID()];
  for (const [i,p] of entries.entries()) {
    const id=ids[i];
    put(join(workspacePaths(p.path).workSessions,id+'.json'),{projectKey:p.projectKey,session:{id,
      member:{id:'codex',engine:'native',resume:'native',label:'Codex',fingerprint:'f'.repeat(64)},
      title:'Same task',draft:'DO-NOT-FORWARD-THIS-PRIVATE-TEXT',updated:6000+i,rounds:[]}});
    put(workspacePaths(p.path).current,chat(randomUUID(),'DO-NOT-FORWARD-THIS-PRIVATE-TEXT',1));
  }
  const index=new WorkspaceIndex((_dir,item)=>item.kind==='work' ?
    item.id===ids[0]?'queued':item.id===ids[1]?'waiting':'running':undefined,async()=>entries);
  const rows=await index.search({query:'',attention:true});
  expect(rows.total).toBe(1);
  expect(rows.rows).toMatchObject([{dir:second.path,status:'waiting',id:ids[1],attention:{type:'waiting'}}]);
  expect(JSON.stringify(rows)).not.toContain('DO-NOT-FORWARD-THIS-PRIVATE-TEXT');
  const map=new Map(rows.rows.map(h=>[h.projectKey,h]));
  expect(projectAttention(first,undefined,map)).toBeUndefined();
  expect(projectAttention({...first,projectKey:second.projectKey},undefined,map)).toBeUndefined();
  const ws=emptyWorkspace(second.path);
  ws.requests=[{id:'need-user',phase:'waiting',created:1,query:{kind:'input',question:'DO-NOT-FORWARD-THIS-PRIVATE-TEXT'},participants:[{agent:'codex',title:'Approval'}]}];
  const hit=projectAttention(second,ws,map);
  expect(hit?.attention).toEqual({type:'request',requestId:'need-user'});
  expect(JSON.stringify(hit)).not.toContain('DO-NOT-FORWARD-THIS-PRIVATE-TEXT');
  expect(projectAttention(second,{...ws, requests:[]},map)?.id).toBe(ids[1]);
});

it('searches the correct project, member, message and file without returning drafts or thread metadata',async()=>{
  const one=project('Alpha'),two=project('Beta'),paths=workspacePaths(one.path);
  const lead=randomUUID(),arch=randomUUID(),work=randomUUID(),consult=randomUUID();
  put(paths.current,chat(lead,'Hello  \nWorld'));
  put(join(paths.archive,arch+'.json'),chat(arch,'archived match',4));
  put(join(paths.archive,lead+'.json'),chat(lead,'superseded match',2));
  put(workspacePaths(two.path).current,chat(randomUUID(),'Hello World',5));
  put(join(paths.workSessions,work+'.json'),{projectKey:one.projectKey,session:{id:work,
    member:{id:'codex',engine:'native',resume:'native',label:'Codex',fingerprint:'f'.repeat(64)},
    title:'Work item',draft:'hidden draft',updated:6000,rounds:[]}});
  put(join(paths.consultations,consult+'.json'),{projectKey:one.projectKey,resumeId:'hidden thread',topic:{id:consult,
    member:{id:'gemini',engine:'native',images:false,continuation:'native',name:'Gemini',fingerprint:'b'.repeat(64)},
    title:'Notes',draft:'hidden draft',updated:7000,calls:1,phase:'failed',
    messages:[{id:randomUUID(),role:'user',text:'Which option?',at:7000,files:['bill.png']}]}});
  put(join(paths.consultations,'lead-'+lead+'.json'),{text:'hidden lead'});
  const index=new WorkspaceIndex((_dir,item)=>item.id===work?'running':undefined,async()=>[one,two,one]);
  const results=await index.search({query:'heLLo world'});
  expect(results.incomplete).toBe(false);
  expect(results.rows.map(h=>[h.projectName,h.matchId])).toEqual([['Beta','anchor-5'],['Alpha','anchor-1']]);
  expect((await index.search({query:'match'})).rows).toMatchObject([{kind:'lead',id:arch,matchId:'anchor-4'}]);
  expect((await index.search({query:'bill.png',status:'failed'})).rows).toMatchObject([{kind:'consult',id:consult}]);
  expect((await index.search({query:'',member:'Codex',status:'running'})).rows).toMatchObject([{id:work}]);
  expect((await index.search({query:'',since:6500})).total).toBe(1);
  expect((await index.search({query:'hidden'})).rows).toEqual([]);
  expect(JSON.stringify(await index.search({query:''}))).not.toContain('hidden');
});
it('ignores damaged files and links, refreshes changed files and rejects replacement projects',async()=>{
  const p=project('original'), paths=workspacePaths(p.path), id=randomUUID();
  const index=new WorkspaceIndex(undefined,async()=>[p]);
  put(paths.current,chat(id,'before'));
  expect((await index.search({query:'before'})).total).toBe(1);
  put(paths.current,chat(id,'after'));
  index.invalidate(p.path);
  expect((await index.search({query:'after'})).total).toBe(1);
  const link=randomUUID();
  put(join(paths.archive,randomUUID()+'.json'),{});
  put(join(root,'elsewhere'),chat(link,'outside'));
  linkSync(join(root,'elsewhere'),join(paths.archive,link+'.json'));
  index.invalidate(p.path);
  expect(await index.search({query:'outside'})).toMatchObject({incomplete:true,total:0});
  renameSync(p.path,p.path+'-old');
  mkdirSync(p.path);
  expect((await index.search({query:'after'})).total).toBe(0);
});
it('shares a cold scan and paginates the newest results without scanning on startup',async()=>{
  const p=project('scale'), paths=workspacePaths(p.path);
  const index=new WorkspaceIndex(undefined,async()=>[p]);
  const count=process.env.AGENT_HUB_SEARCH_BENCH==='1'?10000:110;
  for(let i=1;i<=count;i++){
    const id=randomUUID();
    put(join(paths.archive,id+'.json'),chat(id,'shared words '+i,i));
  }
  const t=performance.now();
  const [cold,second]=await Promise.all([index.search({query:'shared'}),index.search({query:'words',offset:50})]);
  const ready=performance.now();
  const warm=await index.search({query:'words '+count});
  if(count===10000)console.info('Search 10000, cold / warm ms',Math.round(ready-t),Math.round(performance.now()-ready));
  expect(cold.total).toBe(count);
  expect(cold.rows).toHaveLength(50);
  expect(second.rows[0].matchId).toBe('anchor-'+(count-50));
  expect(warm.total).toBe(1);
},60000);

it('warns on measured sustained input growth only, ignoring local rechecks',()=>{
  function round(inputTokens?:number,extra:Partial<WorkRound>={}){
    return {inputTokens,phase:'pending',ended:1,...extra} as WorkRound;
  }
  expect(inputTrend([round(14000),round(15000),round(17000)])).toBeUndefined();
  expect(inputTrend([round(12000),round(),round(18000)])).toBeUndefined();
  expect(inputTrend([round(12000),round(15000),round(18000,{phase:'failed'})])).toBeUndefined();
  expect(inputTrend([round(12000),round(15000),round(undefined,{revalidatedFrom:'old'}),round(18000,{includedCacheRead:5000})]))
    .toEqual({values:[12000,15000,18000],cache:5000});
});

it('groups input by local hour or day and never counts unverified cumulative totals or adds cache twice',()=>{
  const base={kind:'task',agent:'codex',start:new Date(2026,11,20,9,5).getTime(),result:'ok'} as const;
  const rows=[{...base,tokenUsage:{scope:'turn' as const,input:0}},
    {...base,tokenUsage:{scope:'delta' as const,input:100,cacheInInput:true,cacheRead:45}},
    {...base,tokenUsage:{scope:'unknown' as const,input:1000}},
    {...base,start:base.start+3600000,tokenUsage:{scope:'request' as const,input:12,cacheInInput:false,cacheRead:85}}];
  expect(inputSeries(rows,'week')).toMatchObject([{input:112,calls:4,reported:3,includedCache:45,cacheReports:1}]);
  expect(inputSeries(rows,'today')).toMatchObject([{input:12,includedCache:0},{input:100,reported:2}]);
});

it('keeps work assistance on the original session, ranks failed checks above review and ignores a replaced group',()=>{
  const items=['lead','a','b','c'].map((id,i)=>({id,page:i?'work' as const:'lead' as const,key:id,member:'Codex',
    title:'Task',status:'',updated:i,stamp:id,urgent:true,live:false}));
  const prefs={recent:[],pinned:[],seen:{},collapsed:false};
  const workspace={conversationId:'lead',requests:[{id:'approval',repairId:'a',phase:'waiting'}]};
  const work={projectKey:'same',sessions:items.slice(1).map(({id})=>({id,rounds:[{id,phase:id==='a'?'waiting':'pending',
    files:[],verification:id==='b'?'failed':'passed'}]}))};
  const rows=(key:string,current='other')=>attentionRows(items,prefs,current,workspace as never,
    {topics:[],projectKey:key} as never,work as never);
  expect(rows('same').map(r=>[r.entry.id,r.priority])).toEqual([['a',0],['b',1],['c',2]]);
  expect(rows('same','a').map(r=>r.entry.id)).toEqual(['b','c']);
  expect(rows('different','lead')).toHaveLength(0);
});
