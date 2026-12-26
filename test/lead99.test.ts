import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync,rmSync } from 'node:fs';
import { tempDir } from './helpers.js';
import { schedule } from '../src/core/scheduling.js';
import { demand, leadGuidance, saveSkills, skillSettings, selectSkills } from '../src/core/leadSkills/index.js';
import { checkStrategy, goalTotals, strategyFor } from '../desktop/electron/strategy.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import type { CoordinationSetup } from '../desktop/src/shared/coordination.js';
import type { Plan } from '../src/core/types.js';
import type { UsageRecord } from '../src/core/usage.js';

let home:string;
beforeEach(()=>{home=tempDir();vi.stubEnv('AGENT_HUB_HOME',home)});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})});
const cases: {name:string, goal:string, tasks:Plan['tasks'],expected:string}[]=JSON.parse(
  readFileSync(new URL('../benchmarks/lead99/cases.json',import.meta.url),'utf8'));
function setup(plan:Plan){
  const {waves,collisions}=schedule(plan);
  const ids=['codex','gemini'] as const;
  return {
    members:ids.map(id=>({id,resume:'native',engine:'native'})),
    suggested:{tasks:plan.tasks.map((t,i)=>({taskId:t.id,member:ids[i%2],title:t.title}))},
    forcedSequence:waves.length>1||collisions.length?'linked':undefined,
  } as CoordinationSetup;
}
it.each(cases)('routes $name without a model call',sample=>{
  const plan:Plan={...sample,summary:''};
  expect(strategyFor(plan,setup(plan),[],[],sample.goal)?.recommended).toBe(sample.expected);
});
it('limits guidance to relevant skills and never treats preference text as executable settings',()=>{
  const defaults=skillSettings();
  expect(selectSkills('你好',defaults)).toEqual(['communication']);
  const scope={id:'demo',skills:[]};
  const text=demand.run(scope,()=>leadGuidance('请按阶段开发新功能并补测试'));
  expect(text.length).toBeLessThan(700);
  expect(scope.skills).toContain('quality');
  expect(scope.skills).not.toContain('memory');
  validateIpc('hub:leadSkills',[undefined]);
  expect(()=>validateIpc('hub:leadSkills',[{...defaults,command:'echo'}])).toThrow();
  expect(()=>saveSkills({...defaults,preference:'x'.repeat(501)})).toThrow();
  saveSkills({disabled:['strategy','continuous'],preference:'Short answers'});
  expect(leadGuidance('开发项目')).toContain('Short answers');
  const plan:Plan={...cases[0],summary:''};
  expect(strategyFor(plan,setup(plan))).toBeUndefined();
});
it('does not substitute a different member when the designated developer lacks native resume',()=>{
  const plan:Plan={...cases[1],summary:''};
  const s=setup(plan);
  s.members[0]={...s.members[0],engine:'hub'};
  expect(strategyFor(plan,s,['codex'])?.recommended).toBe('solo');
  expect(strategyFor(plan,s,['codex','gemini'])?.recommended).toBe('manual');
  s.strategy=strategyFor(plan,s);
  const c={...s.suggested,combine:false,strategy:'continue' as const};
  expect(()=>checkStrategy(plan,s,c)).toThrow();
  expect(()=>checkStrategy(plan,s,{...c,strategy:'parallel'})).toThrow();
  expect(()=>checkStrategy(plan,s,{...c,strategy:'solo',tasks:c.tasks.slice(0,1)})).toThrow();
});
it('counts failure, cache and missing reports within a single demand only',()=>{
  const rows=[
    {demandId:'d',tokens:24,duration:120,result:'failed',tokenUsage:{input:20,cacheRead:14}},
    {demandId:'d',grantId:'another',tokens:5000},
    {grantId:'g',tokens:60,duration:80,result:'success'},
    {grantId:'g',result:'started',tokens:913,tokenUsage:{scope:'unknown'}},
    {tokens:10000}
  ] as unknown as UsageRecord[];
  expect(goalTotals(rows,'g','d')).toMatchObject({calls:3,reported:2,tokens:84,durationMs:200,
    planningCalls:1,failedCalls:1,planningTokens:24,cacheRead:14,incomplete:true});
});
