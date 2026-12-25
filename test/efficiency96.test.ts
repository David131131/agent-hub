import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, Hub, type Plan, type RunResult } from '../src/core/index.js';
import { usageReport, usageSettings, saveUsageSettings } from '../src/core/usageStore.js';
import { reportSuffices } from '../src/core/localReport.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';
import { grade, expected, files } from './fixtures/ledger96.js';
import { expected as schedules, grade as gradeQueue, files as queueFiles } from './fixtures/queue96.js';
import { compactPatch } from '../desktop/src/components/workSessions/handoff.js';

let root:string;
beforeEach(()=>{root=tempDir();vi.stubEnv('AGENT_HUB_HOME',root);});
afterEach(()=>{vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});});
const plan:Plan={goal:'Update label',summary:'Update label',tasks:[
  {title:'label',type:'frontend',instructions:'change label',dependsOn:[],id:'one'}]};
it('keeps the task and checks but avoids a separate summary only on a clean opt-in run',async()=>{
 const dir=makeRepo();
 try {
  writeFileSync(join(dir,'price.js'),'export const price = 2;\n');
  writeFileSync(join(dir,'package.json'),JSON.stringify({type:'module',scripts:{test:'node --test price.test.js'}}));
  writeFileSync(join(dir,'price.test.js'),"import {price} from './price.js'; if (price<0) throw Error('invalid price');\n");
  git(dir,'add','.'); git(dir,'commit','-m','fixture');
  const claude=new MockAdapter('claude',(_,opts)=>{
    if(opts.mode==='readonly')return {text:'separate review',tokens:400};
    writeFileSync(join(opts.cwd,'price.js'),'export const price = 3;\n');
    return {text:'price updated',tokens:550};
  });
  const config=ConfigSchema.parse({enabledAgents:['claude'],lead:'claude',reviewer:'claude',verification:{maxRepairRounds:0}});
  expect(usageSettings(dir).localReport).toBeUndefined();
  saveUsageSettings(dir,{mode:'balanced',dailyLimit:4,localReport:true});
  const hub=await Hub.open(dir,{config,adapters:{claude}});
  const outcome=await hub.execute(plan,{localReport:usageSettings(dir).localReport,manualReview:true});
  expect(outcome.run.delivery?.verification.status).toBe('passed');
  expect(outcome.run.delivery).toMatchObject({outcome:'pending',localReport:true,published:false});
  expect(outcome.review).toBeUndefined();
  expect((await usageReport(dir)).records.map(r=>r.kind)).toEqual(['task']);
  expect(claude.calls.map(c=>c.opts.mode)).toEqual(['worker']);
  const again = await hub.execute(plan,{localReport:true,review:true,manualReview:true});
  expect(again.review).toBe('separate review');
  expect(claude.calls.map(c=>c.opts.mode)).toEqual(['worker','worker','readonly']);
 } finally {rmSync(dir,{recursive:true,force:true})}
},45000);

it('never suppresses the assigned reviewer on partial, repaired, retried or uncertain results',()=>{
 const clean={ok:true,results:[{ok:true,task:plan.tasks[0],status:'done'}],delivery:{published:true,
    outcome:'completed',verification:{status:'passed',baseline:[],checks:[{state:'passed'}],repairs:[]}}} as unknown as RunResult;
 expect(reportSuffices(plan,clean)).toBe(true);
 const bad=[
  {ok:false},{retryOf:'earlier'},{effectivePlan:plan},{results:[...clean.results,...clean.results]},
  {results:[{...clean.results[0],electronIssue:'deferred'}]},
  ...[{outcome:'partial'},{reviewTaskIds:['one']},{error:'failed'},{comparison:{incomplete:true}},
   ...[{checks:[]},{checks:[{state:'skipped'}]},{status:'failed'},{repairs:[{}]},{baseline:[{state:'failed'}]}]
     .map(over=>({verification:{...clean.delivery!.verification,...over}}))]
    .map(over=>({delivery:{...clean.delivery,...over}})),
 ];
 for(const fields of bad)expect(reportSuffices(plan,{...clean,...fields} as RunResult)).toBe(false);
});
it('uses independent answers for the multi-file ledger and rejects missing results',()=>{
 expect(expected).toEqual({before:[345,294,395,2,3,3],fixed:[135,292,205,3,3,3],fix:[1,2,2]});
 expect(grade(JSON.stringify(expected))).toBe(15);
 expect(grade('{"fix":[1,2,2]}')).toBe(3);
 expect(grade('bad output')).toBe(0);
 for(const f of files){
   const clip=compactPatch(f.path,{text:f.text,truncated:false});
   for(const line of f.text.split('\n').slice(4))expect(clip.text).toContain(line);
   expect(clip.text.length).toBeLessThanOrEqual(1200);
 }
});


it('checks both schedules using only the capacity and color changes', () => {
  expect(schedules).toEqual({ before: [0,0,3,4,5,7,10,11,13,14], after: [0,0,5,0,6,3,6,8,10,11] });
  expect(gradeQueue(JSON.stringify(schedules))).toBe(20);
  expect(gradeQueue('{"before":[]}')).toBe(0);
  for (const file of queueFiles) {
    for (const mode of ['context', 'changes'] as const) {
      const part = compactPatch(file.path, { text: file.text, truncated: false }, mode);
      expect(part.text).toContain('+  return');
      expect(part.text).toContain('-  return');
    }
  }
});
