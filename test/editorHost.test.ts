import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editorCommand } from '../desktop/electron/editorCommands.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { observedCheckout, workProgress } from '../desktop/electron/workSessions/progress.js';
import type { EditorCommand, EditorSource } from '../desktop/src/shared/editor.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { tempDir } from './helpers.js';

const files = vi.hoisted(()=>({listen: (_names:string[])=>{}, stop:vi.fn()}));
vi.mock('../desktop/electron/workSessions/checkoutActivity.js',()=>({
  watchCheckout(_root: string, _key: string, changed:(names:string[])=>void) {
    files.listen = changed;
    return files.stop;
  },
}));

let base: string, dir: string, source: EditorSource;
const path = 'index.ts';
const input = {path:'new.ts', revision:null, text:'const price = 0\n'};
const live = {sessionId:randomUUID(),runId:'20261227-093301-0ace'};
const candidate = {runId:live.runId,head:'f'.repeat(40)};
const sessions = {
  previewRoot(dir:string){return dir;},
  async withIdleProject<T>(_dir:string, action:()=>Promise<T>) {return action();},
};
const idle = {editorActivity:()=>undefined};
const issue = (cmd:EditorCommand) => editorCommand(sessions,idle,cmd,()=>false);
beforeEach(()=>{
  base=tempDir();
  dir=join(base,'project');
  mkdirSync(dir);
  writeFileSync(join(dir,path),'const price = 1\n');
  source={dir,projectKey:projectKey(dir)};
});
afterEach(()=>{
  vi.restoreAllMocks();
  rmSync(base,{recursive:true,force:true,maxRetries:3});
});
it('validates the operation and source independently of the renderer',()=>{
  const valid = (cmd:unknown)=>()=>validateIpc('hub:editor',[cmd]);
  expect(valid({type:'save',source,input})).not.toThrow();
  expect(valid({type:'read',source:{...source,candidate},path})).not.toThrow();
  expect(valid({type:'activity',source,live,path})).not.toThrow();
  for (const cmd of [
    {type:'execute',source,input},
    {type:'list',source,query:{offset:-1}},
    {type:'list',source,query:{folder:'../src'}},
    {type:'save',source:{...source,candidate},input},
    {type:'save',source,input:{...input,revision:'old'}},
    {type:'save',source,input:{...input,text:'a'.repeat(1048577)}},
    {type:'save',source,input:{...input,force:true}},
    {type:'read',source:{dir},path},
    {type:'read',source:{...source,candidate:{...candidate,head:'HEAD'}},path},
    {type:'read',source,path,cwd:base},
    {type:'activity',source,live:{...live,sessionId:'missing'}},
    {type:'activity',source:{...source,candidate},live},
  ]) expect(valid(cmd)).toThrow();
  expect(()=>validateIpc('hub:editorDirty',[true])).not.toThrow();
  expect(()=>validateIpc('hub:editorDirty',['false'])).toThrow();
});

it.each(['/outside','a/../file','first//path','./file','a\\b','C:/file','a\u0000b','a\nb'])(
  'rejects an invalid relative path %j at the bridge', name=>{
    expect(()=>validateIpc('hub:editor',[{type:'read',source,path:name}])).toThrow();
    expect(()=>validateIpc('hub:editor',[{type:'save',source,input:{...input,path:name}}])).toThrow();
  });

it('binds all commands to the opened directory, even for identical replacement projects',async()=>{
  renameSync(dir,dir+'-old');
  mkdirSync(dir);
  writeFileSync(join(dir,path),'const price = 1\n');
  expect(projectKey(dir)).not.toBe(source.projectKey);
  for(const cmd of [
    {type:'list',source,query:{}},{type:'read',source,path},{type:'activity',source,live},{type:'save',source,input},
  ] as const) expect(await issue(cmd)).toEqual({ok:false,error:'stale'});
  expect(existsSync(join(dir,input.path))).toBe(false);
});

it('uses the same project lock as review, revalidates closing and never writes a candidate',async()=>{
  const cmd = {type:'save',source,input} as const;
  const busy = { ...sessions, async withIdleProject():Promise<never> {throw Error('private details');} };
  expect(await editorCommand(busy,idle,cmd,()=>false)).toEqual({ok:false,error:'busy'});
  let checks=0;
  expect(await editorCommand(sessions,idle,cmd,()=>++checks>=3)).toEqual({ok:false,error:'stale'});
  expect(await issue({...cmd,source:{...source,candidate}})).toEqual({ok:false,error:'restricted'});
  expect(existsSync(join(dir,input.path))).toBe(false);
  const lock=vi.spyOn(sessions,'withIdleProject');
  expect(await issue(cmd)).toMatchObject({ok:true,file:{text:input.text}});
  expect(lock).toHaveBeenCalledWith(dir,expect.any(Function));
  expect(await issue(cmd)).toEqual({ok:false,error:'exists'});
  expect(readFileSync(join(dir,input.path),'utf8')).toBe(input.text);
});

it('rejects stale project writes without touching the other writer’s bytes',async()=>{
  const result=await issue({type:'read',source,path});
  if (!result.ok || !('file' in result)) throw Error('read failed');
  writeFileSync(join(dir,path),'const price = 2\n');
  const save = {type:'save',source,input:{...input,path,revision:result.file.revision}} as const;
  expect(await issue(save)).toEqual({ok:false,error:'conflict'});
  expect(readFileSync(join(dir,path),'utf8')).toBe('const price = 2\n');
});

it('serves observed names only for the exact live job and rejects results after a turn has ended',async()=>{
  const root = join(base,'work');
  mkdirSync(root);
  writeFileSync(join(root,path),'under development');
  const record = {root,key:projectKey(root),files:[path]};
  const liveRead = {type:'activity',source,live,path} as const;
  const work={editorActivity:vi.fn(()=>record)};
  expect(await editorCommand(sessions,work,liveRead,()=>false)).toMatchObject({ok:true,file:{text:'under development'}});
  expect(work.editorActivity).toHaveBeenCalledWith(dir,live);
  expect(await editorCommand(sessions,work,{...liveRead,path:'other.ts'},()=>false)).toEqual({ok:false,error:'stale'});
  expect(await issue(liveRead)).toEqual({ok:false,error:'stale'});
  const ended = {editorActivity:vi.fn<()=>typeof record|undefined>().mockReturnValueOnce(record)};
  expect(await editorCommand(sessions,ended,liveRead,()=>false)).toEqual({ok:false,error:'stale'});
  expect(await issue({type:'activity',source,live})).toEqual({ok:true,activity:[]});
});

it('keeps a bounded, filtered list outside persisted progress and clears it when the worker stops',()=>{
  const round: WorkRound={id:live.runId,taskId:'work',started:Date.now(),phase:'running',
    message:'Preparing',activity:[],files:[],checks:[],prompt:'test'};
  const controller=new AbortController();
  const progress=workProgress(round,controller.signal,()=>{});
  const events=progress.observe(dir,source.projectKey);
  expect(observedCheckout(round)).toBeUndefined();
  progress.stage('dispatching');
  events.onProcess('spawn');
  files.listen(['.config/foo.ts','src/sensitive.log','keys/passwords.json','sessions.json',
    'node_modules/x/index.js','a.txt','src/code.ts','src/code.ts']);
  expect(observedCheckout(round)?.files).toEqual(['src/code.ts','a.txt']);
  files.listen(Array.from({length:25},(_,i)=>'src/worker-'+i+'.py'));
  const list=observedCheckout(round)?.files;
  expect(list).toHaveLength(16);
  expect(list?.[0]).toBe('src/worker-24.py');
  expect(JSON.stringify(round)).not.toMatch(/worker-|src\/code|a\.txt/);
  controller.abort();
  files.listen(['late.ts']);
  expect(observedCheckout(round)).toBeUndefined();
  expect(files.stop).toHaveBeenCalledOnce();
  progress.dispose();
});
