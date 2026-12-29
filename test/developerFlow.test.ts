import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema } from '../src/core/config.js';
import { checkedTaskTree } from '../src/core/recovery.js';
import { workRoot } from '../src/core/review.js';
import { rootRevision, assertPublishable } from '../src/core/git.js';
import { meterTurn, onUsageChanged, usageFolder, usageReport } from '../src/core/usageStore.js';
import { verify, type CheckProgress } from '../src/core/verification.js';
import { canApplyImportChoice, importLeads } from '../desktop/src/shared/importLead.js';
import { conversationTitle } from '../desktop/src/shared/conversations.js';
import type { AgentSnapshot, ConfigSnapshot } from '../desktop/src/shared/types.js';
import { git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => { vi.stubEnv('AGENT_HUB_HOME', tempDir()); });
afterEach(() => vi.unstubAllEnvs());
const cfg = ConfigSchema.parse({lead:'claude', enabledAgents:['claude','codex','gemini']});
const accounts = [
  {id:'claude', disabled:true, installed:true, auth:'ok'},
  {id:'codex', installed:true, auth:'ok'},
  {id:'gemini', installed:true, auth:'unknown'},
  {id:'qwen', installed:true, auth:'ok'},
] as AgentSnapshot[];
const choice = {from:'claude', lead:'codex'} as const;

it('offers only an already connected team lead when the default account is off', () => {
  expect(importLeads(cfg,accounts)).toEqual(['codex']);
  expect(importLeads(cfg,accounts.slice(1))).toEqual([]);
  expect(importLeads({...cfg,workMode:'local-only'},accounts)).toEqual([]);
  expect(importLeads(cfg,accounts.map(a => ({...a,disabled:true})))).toEqual([]);
});
it('respects explicit project or saved team settings and rechecks stale account choices', () => {
  const config = {globalEffective:cfg,effective:cfg,projectRaw:null} as ConfigSnapshot;
  expect(canApplyImportChoice(config,accounts,choice)).toBe(true);
  expect(canApplyImportChoice({...config,projectRaw:{}},accounts,choice)).toBe(false);
  expect(canApplyImportChoice({...config,team:cfg},accounts,choice)).toBe(false);
  expect(canApplyImportChoice(config,accounts.slice(1),choice)).toBe(false);
  expect(canApplyImportChoice(config,accounts,{from:'gemini',lead:'codex'})).toBe(false);
  expect(canApplyImportChoice(config,accounts,{from:'claude',lead:'gemini'})).toBe(false);
});
it('keeps manual titles and avoids exposing source lines in generated conversation titles', () => {
  const messages = [{role:'user' as const,id:'m',timestamp:'2026-01-01T00:00:00Z',content:'\n修复项目导入。\nprivate.ts'}];
  expect(conversationTitle({messages})).toBe('修复项目导入。');
  expect(conversationTitle({messages,conversationTitle:'private.ts 完整标题'})).toBe('private.ts 完整标题');
});

const result = {ok:true,stdout:'',stderr:'',exitCode:0,text:'done',durationMs:10,tokens:20};
it('signals the correct project on reserve, completion, failed preflight and collector errors', async () => {
  const dir = tempDir(), other = tempDir(), events:string[] = [];
  const unsubscribe = onUsageChanged(path => {events.push(path); throw Error('window closed');});
  try {
    await meterTurn(dir,'codex',{kind:'task'},undefined,async()=>{
      expect(events).toEqual([dir]);
      expect((await usageReport(dir)).records).toMatchObject([{result:'started',inFlight:true}]);
      await meterTurn(other,'gemini',{kind:'consultation'},undefined,async()=>({...result,dispatched:false}));
      expect((await usageReport(other)).today).toBe(0);
      return result;
    });
    expect(events).toEqual([dir,other,other,dir]);
    expect((await usageReport(dir)).records).toMatchObject([{tokens:20,result:'ok'}]);
    expect((await usageReport(dir)).records[0].inFlight).toBeUndefined();
  } finally { unsubscribe(); }
  await expect(meterTurn(dir,'codex',{kind:'task'},undefined,async()=>{throw Error('failed');})).rejects.toThrow();
  expect(events).toHaveLength(4);
  expect((await usageReport(dir)).records.filter(r=>r.result==='failed')).toHaveLength(1);
});
it('counts an interrupted reservation but does not advertise it as a live call', async () => {
  const dir=tempDir();
  await meterTurn(dir,'codex',{kind:'task'},undefined,async()=>result);
  const root=usageFolder(dir), day=readdirSync(root).find(n=>/^\d{4}-/.test(n))!;
  writeFileSync(join(root,day,'1.json'),JSON.stringify({agent:'codex',start:Date.now(),kind:'task',result:'started',inFlight:true}));
  const report=await usageReport(dir);
  expect(report.today).toBe(1);
  expect(report.records[0].inFlight).toBeUndefined();
});

it('reads a complete root and ref in one operation, preserving all publication guards', async () => {
  const dir=makeRepo(), base=git(dir,'rev-parse','HEAD'), ref='refs/heads/main';
  expect(await rootRevision(dir)).toEqual({head:base,ref});
  await assertPublishable(dir,base,ref);
  const sub=join(dir,'src');
  mkdirSync(sub);
  expect(await rootRevision(sub)).toBeUndefined();
  git(dir,'checkout','-q','-b','topic/中文');
  expect(await rootRevision(dir)).toEqual({head:base,ref:'refs/heads/topic/中文'});
  await expect(assertPublishable(dir,base,ref)).rejects.toThrow();
  git(dir,'checkout','-q','--detach');
  expect(await rootRevision(dir)).toBeUndefined();
  git(dir,'checkout','-q','main');
  writeFileSync(join(dir,'README.md'),'my edit');
  await expect(assertPublishable(dir,base,ref)).rejects.toThrow();
  git(dir,'commit','-qam','saved');
  await expect(assertPublishable(dir,base,ref)).rejects.toThrow();
  const empty=tempDir();
  git(empty,'init','-b','main');
  expect(await rootRevision(empty)).toBeUndefined();
});
it('checks the actual checkout and its owner again on each handoff', async () => {
  const dir = makeRepo(), owner = makeRepo(), source = '20261229-021503-f402';
  const branch = 'agent-hub/' + source + '/work';
  const head = git(dir, 'rev-parse', 'HEAD');
  const tree = join(workRoot(dir, source), 'work');
  git(dir, 'worktree', 'add', '-b', branch, tree, head);
  const check = (repo = dir) => checkedTaskTree(dir, 'work', source, head, repo);
  expect(await check()).toMatchObject({ dir: tree, branch });
  await expect(check(owner)).rejects.toThrow();
  git(tree, 'checkout', '-q', '--detach');
  await expect(check()).rejects.toThrow();
  git(tree, 'checkout', '-q', branch);
  expect(await check()).toMatchObject({ dir: tree, branch });
  git(tree, 'commit', '--allow-empty', '-m', 'new change');
  await expect(check()).rejects.toThrow();
});
it('emits bounded command progress without output and never treats output as a passed check',async()=>{
  const dir=tempDir(), events:(CheckProgress|undefined)[]=[];
  writeFileSync(join(dir,'a.txt'),'hello');
  const name='custom-private-argument';
  const checks=await verify({dir,original:dir,settings:cfg.verification,files:['a.txt'],baseline:[],
    progress:()=>{},onProgress:event=>events.push(event),
    commands:[{name,argv:[process.execPath,'-e','console.log("private output");process.exitCode=1']}],
  });
  expect(events[0]).toMatchObject({index:2,total:2,name:'项目检查'});
  expect(events.some(e=>e?.lastOutput)).toBe(true);
  expect(events.at(-1)).toBeUndefined();
  expect(JSON.stringify(events)).not.toContain('private');
  expect(checks.map(c=>c.state)).toEqual(['passed','failed']);
});
it('separates waiting for approval from running and clears progress on rejection',async()=>{
  const dir=tempDir(), events:(CheckProgress|undefined)[]=[];
  const checks=await verify({dir,original:dir,settings:cfg.verification,baseline:[],
    progress:()=>{},onProgress:event=>events.push(event),
    commands:[{name:'npm run test',argv:['npm','run','test']}],
    permissions:{mode:'ask',approve:async()=>false},
  });
  expect(events[0]).toEqual({index:1,total:1,name:'npm run test'});
  expect(events.at(-1)).toBeUndefined();
  expect(checks[0].state).toBe('skipped');
});
