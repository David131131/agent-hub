import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fixture = resolve('benchmarks/validation915');
const nativeTypes = Number(process.versions.node.split('.')[0]) * 100 + Number(process.versions.node.split('.')[1]);
it.skipIf(nativeTypes < 2213)('recreates the fixed gallery and distinguishes working, stale and tampered candidates', () => {
  const root=mkdtempSync(join(tmpdir(),'qa915-gallery-'));
  const path=join(root,'candidate');
  const run=(name:string,target:string,code:number)=>{
    const result=spawnSync(process.execPath,[join(fixture,name+'.mjs'),target],{encoding:'utf8',timeout:20000});
    expect(result.status,result.stderr || result.stdout).toBe(code);
    return result.stdout?JSON.parse(result.stdout):null;
  };
  const judge=(code:number)=>run('judge',path,code);
  const replace=(file:string,old:string,update:string)=>{
    const location=join(path,'src',file+'.ts');
    writeFileSync(location,readFileSync(location,'utf8').replace(old,update));
  };
  try {
    const first=run('prepare',path,0);
    expect(run('prepare',join(root,'repeat'),0)).toEqual(first);
    run('prepare',path,1);
    expect(judge(1)).toMatchObject({status:'failed',quality:{passed:8,failed:15,skipped:0}});
    replace('contract','list():','list(filter?: Filter):');
    replace('bridge',"() => invoke('desk:list', undefined)","filter => invoke('desk:list', filter)");
    writeFileSync(join(path,'src/main.ts'),[
      "export function handle(channel:string,p:any,rows:any[]){",
      "  if(channel!=='desk:list')throw Error('BAD_CHANNEL')",
      "  const data=rows.map(r=>({...r}))",
      "  if(p===undefined)return data",
      "  if(!p||Object.getPrototypeOf(p)!==Object.prototype||Reflect.ownKeys(p).length!==2||",
      "    !Object.hasOwn(p,'zone')||!Object.hasOwn(p,'openOnly')||!['all','east','west'].includes(p.zone)||",
      "    typeof p.openOnly!=='boolean')throw Error('BAD_FILTER')",
      "  return data.filter(r=>(p.zone==='all'||p.zone===r.zone)&&(!p.openOnly||r.open))",
      "    .sort((a,b)=>b.priority-a.priority||(a.id<b.id?-1:a.id>b.id?1:0))",
      "}"
    ].join('\n'));
    writeFileSync(join(path,'src/panel.ts'),[
      "export function createPanel(api:any,paint:any){",
      "  let current=0",
      "  return {async refresh(zone:string,openOnly:boolean){",
      "    const stamp=++current",
      "    paint({kind:'loading',rows:[],message:''})",
      "    try {",
      "      const rows=await api.list({zone,openOnly})",
      "      if(stamp!==current)return",
      "      paint({kind:rows.length?'ready':'empty',rows,message:rows.length?'':'暂无工单'})",
      "    } catch {",
      "      if(stamp===current)paint({kind:'error',rows:[],message:'加载失败，请重试'})",
      "    }",
      "  }}",
      "}"
    ].join('\n'));
    writeFileSync(join(path,'test/added.test.mjs'),[
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      "import { handle } from '../src/main.ts'",
      "import { createPanel } from '../src/panel.ts'",
      "test('bad',()=>assert.throws(()=>handle('desk:list',null,[]),/BAD_FILTER/))",
      "test('filter',()=>assert.deepEqual(handle('desk:list',{zone:'all',openOnly:true},[{open:false}]),[]))",
      "test('race',async()=>{const states=[];const p=createPanel({list:async()=>[]},s=>states.push(s.kind));",
      "  await Promise.all([p.refresh('all',true),p.refresh('all',true)]);assert.deepEqual(states,['loading','loading','empty'])})",
    ].join('\n'));
    expect(judge(0)).toMatchObject({...first,status:'passed',quality:{passed:23,failed:0,skipped:0}});
    replace('panel','if(stamp===current)','');
    expect(judge(1).tests.filter((r:{ok:boolean})=>!r.ok)).toEqual([{name:'late-failure',ok:false}]);
    writeFileSync(join(path,'test/legacy.test.mjs'),'');
    expect(judge(1).tests).toContainEqual({name:'frozen-files',ok:false});
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
},45000);
