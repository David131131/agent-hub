import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactToolEvidence, runHubLoop } from '../src/core/engine/loop.js';
import type { ToolMessage } from '../src/core/engine/protocol.js';
import { createToolSession, hubTools } from '../src/core/hubTools/index.js';
import { hubStageUsage } from '../src/core/validation915/usage.js';
import type { UsageRecord } from '../src/core/usage.js';
import { reviewPrompt } from '../src/core/prompts.js';

let dir:string;
const record=(n:number,after=false):UsageRecord=>({kind:'task',start:n,agent:'ollama',tokens:n,runId:'same',
  result:'ok',tokenUsage:{scope:'request'},...(after ? {afterHubCheck:true} : {})});
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'hub-usage-'));
  vi.stubEnv('AGENT_HUB_HOME',dir);
});
afterEach(()=>{
  vi.unstubAllEnvs();
  rmSync(dir,{recursive:true,force:true});
});
it('only estimates a suffix after an observed check within one complete round',()=>{
  const a=record(15), b=record(4,true), c=record(10,true);
  expect(hubStageUsage([a,b,c],29)).toEqual({tokens:14,total:29,method:'estimated'});
  for(const changed of [{agent:'gemini' as const},{result:'started' as const},{runId:'other'},
    {tokenUsage:{scope:'unknown' as const}},{tokens:undefined},{kind:'review' as const}]){
    expect(hubStageUsage([a,{...b,...changed},c],29)).toBeUndefined();
  }
  expect(hubStageUsage([b,c],14)).toBeUndefined();
  expect(hubStageUsage([a,b],18)).toBeUndefined();
  expect(hubStageUsage([a,b,a],34)).toBeUndefined();
});
it('revalidates same-size file changes, masked lines, new permissions and exact edit state across reads and search',async()=>{
  const signal=new AbortController().signal;
  const approve=vi.fn(async()=>true);
  const session=createToolSession({cwd:dir,mode:'ask',signal,approve});
  const call=(name:string,args:Record<string,string>)=>session.execute({name,arguments:args});
  const file=join(dir,'src.txt');
  writeFileSync(file,'theme=red\npassword=example\n');
  expect((await call('read_file',{path:'src.txt'})).output).toContain('theme=red');
  expect((await call('search_files',{query:'example'})).output).not.toContain('example');
  expect((await call('search_files',{query:'red'})).output).toContain('src.txt:1');
  writeFileSync(file,'theme=sky\npassword=otherxx\n');
  expect((await call('search_files',{query:'red'})).output).not.toContain('src.txt:');
  expect((await call('edit_file',{path:'src.txt',oldText:'sky',newText:'red'})).ok).toBe(false);
  expect((await call('read_file',{path:'src.txt'})).output).toContain('theme=sky');
  approve.mockResolvedValueOnce(false);
  expect(await call('read_file',{path:'src.txt'})).toMatchObject({denied:true});
  expect(approve).toHaveBeenCalledTimes(7);
});
it('executes every requested check, keeps the last receipt, and never merges an error or an altered result',async()=>{
  const text='node --test · 退出码 0\n'+'long summary '.repeat(70);
  const messages:ToolMessage[]=[];
  for(const id of ['a','b'])messages.push({role:'assistant',content:'',calls:[{id,name:'run_check',arguments:{task:'test'}}]},
    {role:'tool',name:'run_check',id,content:text});
  const copy=compactToolEvidence(messages);
  expect(copy[1].content.length).toBeLessThan(40);
  expect(copy[3].content).toBe(text);
  for(const prefix of ['bad','工具执行失败。\n','…']){
    const withFailure=messages.map(m=>m.role==='tool'?{...m,content:prefix+text}:m);
    expect(compactToolEvidence(withFailure)).toEqual(withFailure);
  }
  let request=0;
  const execute=vi.fn(async()=>({ok:true,output:text}));
  const result=await runHubLoop('Run twice',{mode:'worker',cwd:dir},{
    tools:hubTools,execute,
    turn:async({messages:history})=>{
      const id=String(++request);
      if(request===3) expect(history.filter(m=>m.role==='tool'&&m.content===text)).toHaveLength(1);
      return {ok:true,text:'done',stdout:'',stderr:'',exitCode:0,durationMs:10,tokens:10,
        calls:request===3?[]:[{id,name:'run_check',arguments:{task:'test'}}]};
    },
  });
  expect(result).toMatchObject({ok:true,tokens:30});
  expect(execute).toHaveBeenCalledTimes(2);
});
it('does not represent a text-only review as tool execution',()=>{
  const plan={goal:'review',summary:'review',tasks:[]};
  expect(reviewPrompt(plan,[],true,false,'kimi','smart')).toContain('只依据所给材料');
  expect(reviewPrompt(plan,[],true,false,'ollama','deep')).toContain('不声称');
  expect(reviewPrompt(plan,[],true,true,'codex','smart')).toContain('200 字');
});
