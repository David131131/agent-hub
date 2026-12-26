import { afterEach, expect, it } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { ConfigSchema } from '../src/core/config.js';
import { discoverChecks, verify } from '../src/core/verification.js';
import { proposalAssignments } from '../src/core/router.js';
import { compactToolEvidence } from '../src/core/engine/loop.js';
import type { ToolMessage } from '../src/core/engine/protocol.js';
import { repairBrief } from '../desktop/src/shared/repairBrief.js';

const temp:string[]=[];
afterEach(()=>{for(const dir of temp.splice(0)) rmSync(dir,{recursive:true,force:true});});
const settings=ConfigSchema.parse({}).verification;
function project(scripts: Record<string,string>) {
  const dir=tempDir(); temp.push(dir);
  writeFileSync(join(dir,'package.json'), JSON.stringify({scripts}));
  return dir;
}
it('respects explicit choices ahead of suggestions while leaving unassigned tasks open',()=>{
  const t={id:'a',type:'frontend',title:'UI',instructions:'edit',dependsOn:[]} as const;
  const tasks=[{...t,dependsOn:[],agent:'codex' as const},{...t,id:'b',dependsOn:[],agent:'gemini' as const},{...t,id:'c',dependsOn:[]}];
  expect(proposalAssignments(tasks)).toEqual({a:'codex',b:'gemini'});
  expect(proposalAssignments(tasks,{b:'claude'})).toEqual({a:'codex',b:'claude'});
});
function read(id:string,path='item.ts',content='x'.repeat(4000),name='read_file'):ToolMessage[] {
  return [{role:'assistant',content:'',calls:[{id,name,arguments:{path}}]},{role:'tool',id,name,content}];
}
it('shrinks identical large repeated evidence on the wire and keeps the latest full receipt and history',()=>{
  const input=[...read('a'), ...read('b')];
  const copy=compactToolEvidence(input);
  expect(input[1].content).toHaveLength(4000);
  expect(copy[1].content.length).toBeLessThan(50);
  expect(copy[3]).toEqual(input[3]);
  expect(copy).toHaveLength(4);
});
it('never combines different paths, modified content, failures, incomplete reads or evidence across a write',()=>{
  for (const middle of [read('c','else.ts'),read('c','item.ts','y'.repeat(4000))]){
    const input=[...read('a'),...middle];
    expect(compactToolEvidence(input)).toEqual(input);
  }
  for(const value of ['工具执行失败。\n','已截断…']){
    const content=value+'x'.repeat(1000);
    const input=[...read('a','a',content),...read('b','a',content)];
    expect(compactToolEvidence(input)).toEqual(input);
  }
  const input=[...read('a'), ...read('w','item.ts','ok','edit_file'), ...read('b')];
  expect(compactToolEvidence(input)).toEqual(input);
});
it('extracts targeted failure evidence without dumping the transcript or the passed command output',()=>{
  const draft=repairBrief({id:'a',head:'b',files:['src/search.ts','.env','src/search.ts'],checks:[
    {name:'test',state:'failed',detail:'unrelated log\nFAIL test/search.ts > blank query\nAssertionError: expected 3 /Users/person/private.txt\nmore logs'},
    {name:'types',state:'passed',detail:'private data'},
  ]},'搜索');
  expect(draft).toContain('FAIL test/search.ts > blank query');
  expect(draft).toContain('AssertionError: expected 3');
  expect(draft).toContain('types');
  expect(draft).not.toMatch(/\/Users|\.env|unrelated|private data|more logs/);
  expect(draft.match(/src\/search.ts/g)).toHaveLength(1);
});
it('adds a fixed Vitest timeout only for explicit rechecks of a standard script',()=>{
  const standard=project({test:'vitest run'});
  const other=project({test:'vitest run && node more.js'});
  expect(discoverChecks(standard,settings)[0].argv).toEqual(['npm','run','test']);
  expect(discoverChecks(standard,settings,{extendedTests:true})[0].argv).toEqual(['npm','run','test','--','--testTimeout=60000']);
  expect(discoverChecks(other,settings,{extendedTests:true})[0].argv).toEqual(['npm','run','test']);
});
it.each(['batch','ask','separate'])('uses scoped %s consent for 5 stages and never turns a refusal into a pass',async mode=>{
  const dir=project({typecheck:'exit 1',test:'exit 1',build:'exit 1'});
  const events:string[]=[];
  for(let i=0;i<5;i++){
    const checks=await verify({dir,original:dir,settings,batchChecks:mode!=='ask',progress:()=>{},commands:discoverChecks(dir,settings),
      permissions:{mode:'ask', approve:async req=>{
        events.push(req.detail!);
        if (mode==='separate' && req.kind==='check') req.askSeparately?.();
        return false;
      }}});
    expect(checks.map(c=>c.state)).toEqual(['skipped','skipped','skipped']);
  }
  expect(events).toHaveLength(mode==='batch'?5:mode==='ask'?15:20);
});
it('requests fresh approval if an earlier accepted script changes the later check',async()=>{
  const dir=project({typecheck:'node -e "require(\'fs\').writeFileSync(\'package.json\',\'{}\')"',test:'exit 0'});
  let approvals=0;
  const checks=await verify({dir,original:dir,settings,batchChecks:true,progress:()=>{},commands:discoverChecks(dir,settings),
    permissions:{mode:'ask',approve:async()=>++approvals===1}});
  expect(approvals).toBe(2);
  expect(checks.map(c=>c.state)).toEqual(['passed','skipped']);
});
it('reports checks as they finish without copying command output to progress', async () => {
  const dir = project({typecheck:'node -e "console.log(123)"', test:'exit 1'});
  const events: string[] = [];
  const checks = await verify({dir, original:dir, settings, commands:discoverChecks(dir,settings),
    progress: title => events.push(title),
    onCheck: item => {
      expect(item).not.toHaveProperty('detail');
      events.push(item.name + ' ' + item.state);
    },
    permissions:{mode:'ask', approve: async req => req.title.includes('typecheck')}});
  expect(events).toEqual(['基线 · npm run typecheck','npm run typecheck passed','已跳过 · npm run test','npm run test skipped']);
  expect(checks.map(c => c.state)).toEqual(['passed','skipped']);
});
it('keeps successful test counts visible above noisy warnings, never trusts them as a verdict', async () => {
  for (const code of [0,1]) {
    const dir = project({test:'node -e "console.log(\'Tests  22 passed | 2 skipped (24)\');console.error(\'warning\'.repeat(500));process.exit('+code+')"'} );
    const [result] = await verify({dir, original:dir, settings, commands:discoverChecks(dir,settings), progress:()=>{}});
    expect(result.state).toBe(code ? 'failed' : 'passed');
    if (!code) expect(result.detail).toBe('Tests  22 passed | 2 skipped (24)');
  }
});
