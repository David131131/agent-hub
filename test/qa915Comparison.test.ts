import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const cli=resolve('benchmarks/validation915/compare.mjs');
const {compare}=await import(pathToFileURL(cli).href);
const a='0.9.14',b='0.9.15';

function run(version:string,n:number,amount=100,options:Record<string,unknown>={}){
  return {
    id:version+'-'+n,version,pair:n,task:'demo',base:'abc123',promptHash:'a'.repeat(64),seedHash:'b'.repeat(64),
    member:'codex',model:'Demo model',effort:'high',cliVersion:'0.7.0',profile:'fresh-v1',
    status:'passed',quality:{passed:23,failed:0,skipped:0},missing:0,
    total:amount+20,coding:amount,input:amount-5,cached:5,output:5,cacheInInput:true,splitTrusted:true,
    self:10,selfCount:4,selfUncachedOutput:8,selfMethod:'first-check-v1',increments:7,cliCalls:1,
    ...options
  };
}
const report=(...runs:unknown[])=>compare({a,b,runs});
const pair=(options:Record<string,unknown>={})=>report(run(a,1),run(b,1,70,options)).groups[0].pairs[0];

describe('Offline v915 paired evidence',()=>{
  it('uses per-pair differences, interpolated quartiles and median absolute deviation',()=>{
    const rows=[10,20,45,65].flatMap((amount,i)=>[run(a,i,100),run(b,i,amount)]);
    const {groups,paired,unpaired}=report(...rows.reverse());
    expect(paired).toBe(4);
    expect(unpaired).toEqual([]);
    const metrics=groups[0].bothPassed.metrics;
    expect(metrics.coding.delta).toEqual({n:4,min:-90,q25:-82.5,median:-67.5,q75:-50,iqr:32.5,mad:17.5,max:-35});
    expect(metrics.total.pct.median).toBeCloseTo(-56.25);
    expect(metrics.duration.delta).toMatchObject({n:0,median:null});
    expect(metrics.cliCalls.a.median).toBe(1);
    expect(metrics.increments.a.median).toBe(7);
  });

  it('does not confuse difference of medians with median of paired changes',()=>{
    const runs=[[100,80],[150,200],[400,210]].flatMap(([x,y],i)=>[run(a,i,x),run(b,i,y)]);
    const stats=report(...runs).groups[0].bothPassed.metrics.coding;
    expect(stats.a.median).toBe(150);
    expect(stats.b.median).toBe(200);
    expect(stats.delta.median).toBe(-20);
  });

  it('keeps vendors, allocation recipes and trials separate even when pair ordinals coincide',()=>{
    const other={member:'gemini',model:'Demo Gemini',profile:'different-v2',effort:'balanced',
      splitTrusted:false,cacheInInput:null,cached:999,self:null,selfMethod:null};
    const result=report(run(a,1),run(a,1,125,{...other,id:'A-2'}),run(b,1,75,{...other,id:'B-2'}),run(b,1,110));
    expect(result.groups.map((g:any)=>[g.key.member,g.all.metrics.coding.delta.median,g.all.metrics.uncachedOutput.delta.n]))
      .toEqual([['codex',10,1],['gemini',-50,0]]);
    expect(result.arms[0]).toMatchObject({qualityConfirmed:2,withoutSplit:1,withoutSelf:1});
  });

  it.each(['member','profile','effort','model','cliVersion','task','base','seedHash','promptHash','pair'] as const)(
    'requires a matching %s',key=>{
      const result=report(run(a,1),run(b,1,70,{[key]:'c'.repeat(64)}));
      expect(result.paired).toBe(0);
      expect(result.unpaired).toHaveLength(2);
    });

  it('excludes all ambiguous attempts and rejects duplicate runs',()=>{
    const result=report(run(a,1),run(a,1,55,{id:'duplicate-arm'}),run(b,1),run('stale',2),run(a,3,100,{model:'<model>'}));
    expect(result.paired).toBe(0);
    expect(result.unpaired.filter((item:any)=>item.reason==='duplicate-arm')).toHaveLength(3);
    expect(result.unpaired).toContainEqual({id:a+'-3',reason:'invalid-identity',fields:['model']});
    expect(()=>report(run(a,1),run(a,1))).toThrow(/duplicate/);
    expect(()=>compare({a,b:a,runs:[]})).toThrow(/distinct/);
  });

  it('retains failures and cancellations with cost, and does not count unknown quality as confirmed',()=>{
    const rows=report(run(a,1),run(b,1,20,{status:'failed',quality:{passed:22,failed:1,skipped:0}}),
      run(a,2),run(b,2,70,{status:'cancelled',quality:null}),
      run(a,3),run(b,3,70,{quality:{passed:22,failed:0,skipped:1}}),
      run(a,4),run(b,4,70,{quality:{passed:5,failed:0,skipped:0}}));
    expect(rows.arms[1].outcomes).toEqual({failed:1,cancelled:1,passed:2,unverified:0});
    expect(rows.groups[0].all.metrics.total.delta.n).toBe(4);
    expect(rows.groups[0].bothPassed.pairs).toBe(0);
    expect(rows.groups[0].pairs[3].sameChecks).toBe(false);
    expect(pair({scope:'different-test-v2'}).qualityPassed).toBe(false);
  });

  it.each([1,-1,undefined,null,0.5,'0'])('keeps the reported subtotal when missing=%s, without imputing a total',missing=>{
    const r=report(run(a,1),run(b,1,70,{missing}));
    expect(r.rows[1].reported.total).toBe(90);
    expect(r.rows[1].values.total).toBeNull();
    expect(r.groups[0].bothPassed.metrics.total).toMatchObject({missingPairs:1,a:{n:0},b:{n:0}});
    expect(r.groups[0].bothPassed.metrics.cliCalls.delta.n).toBe(1);
  });

  it.each([{splitTrusted:false},{cacheInInput:false},{cacheInInput:null},{cached:999},
    {output:null},{input:80},{uncached:999},{uncachedOutput:1},{cached:-1}])(
    'withholds untrustworthy cache splits %j while retaining coding totals',options=>{
      const {deltas}=pair(options);
      expect(deltas.coding.delta).toBe(-30);
      expect(deltas.uncachedOutput).toBeNull();
      expect(deltas.selfUncachedOutput).toBeNull();
    });

  it('allows a self estimate only for a shared, valid measurement boundary',()=>{
    const result=report(run(a,1),run(b,1,70,{selfMethod:'other'}),
      run(a,2),run(b,2,60,{self:12}),run(a,3),run(b,3,100,{self:101}),
      run(a,4,100,{selfMethod:'other'}),run(b,4,100,{selfMethod:'other',self:9}));
    const {all}=result.groups[0];
    expect(all.noSharedSelfMethod).toBe(2);
    expect(all.selfEstimates.map((s:any)=>[s.method,s.metrics.self.delta.median]))
      .toEqual([['first-check-v1',2],['other',-1]]);
    expect(pair({selfCount:8}).deltas.self).toBeNull();
    expect(pair({selfUncachedOutput:0}).deltas.selfUncachedOutput).toBeNull();
  });

  it('keeps actual zero usage but leaves percentages relative to zero undefined',()=>{
    const zero=run(a,1,0,{input:0,cached:0,output:0,total:0,cliCalls:0,increments:0,self:0,selfCount:0,selfUncachedOutput:0});
    const result=report(zero,run(b,1,40));
    expect(result.groups[0].pairs[0].deltas.coding).toEqual({a:0,b:40,delta:40,pct:null});
    expect(result.groups[0].bothPassed.metrics.coding.pct).toMatchObject({n:0,median:null});
    expect(pair({total:69}).deltas.coding).toBeNull();
  });

  it('audits the legacy format but never promotes unrelated rows to strict pairs',()=>{
    const fields={base:'legacy',planning:5,generation:10,coding:85,total:100,cached:70,uncached:10,output:5,uncachedOutput:15,
      initial:60,self:25,selfCache:20,selfUncachedOutput:5,increments:7,initialCount:4,selfCount:3,missing:0};
    const r=compare({old:fields,Repeat:{...fields,missing:1,total:99}});
    expect(r.mode).toBe('legacy-audit-only');
    expect(r.paired).toBe(0);
    expect(r.rows[0].arithmetic).toEqual({total:true,coding:true,uncachedOutput:true,self:true,increments:true,selfSplit:true});
    expect(r.rows[1]).toMatchObject({completeness:'partial',arithmetic:{total:false}});
  });

  it('reports only the scalar allowlist when called as a CLI',()=>{
    const root=mkdtempSync(join(tmpdir(),'qa915-cli-'));
    try{
      const file=join(root,'runs.json');
      writeFileSync(file,JSON.stringify({a,b,runs:[run(a,1),run(b,1,80,{rawLog:'private-test-marker'})]}));
      const result=spawnSync(process.execPath,[cli,file],{encoding:'utf8'});
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('private-test-marker');
      expect(JSON.parse(result.stdout).paired).toBe(1);
      writeFileSync(file,'not JSON private-test-marker');
      const bad=spawnSync(process.execPath,[cli,file],{encoding:'utf8'});
      expect(bad.status).toBe(2);
      expect(bad.stderr).not.toContain('private-test-marker');
    }finally{rmSync(root,{recursive:true,force:true});}
  });
});
