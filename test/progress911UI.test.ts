import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import type {WorkRound} from '../desktop/src/shared/workSessions.js';
import type {GoalUsage} from '../desktop/src/shared/coordination.js';
import {activityLabel, activitySince, approving, extraActivity, needsHelp, observedFiles, progressLabel, progressMessage, queued, recentActivity}
  from '../desktop/src/components/workSessions/progress.js';
import {usageSummary} from '../desktop/src/components/leadRouting/usage.js';
import {progress911} from '../desktop/src/i18n/progress911.js';
import {usage as roundUsage} from '../desktop/src/components/workSessions/model.js';
import {language, setLanguage} from '../desktop/src/i18n/index.js';
import {english} from '../desktop/src/i18n/strings.js';

const turn = (fields: Partial<WorkRound> = {}): WorkRound => ({
  id:'r',taskId:'t',prompt:'Implement the export menu',started:1000,phase:'running',
  message:'等待成员执行',activity:['准备独立工作目录','等待成员执行'],files:[],checks:[],
  live:{stage:'executing',since:2500},...fields,
});

describe('Current work and last observed activity',()=>{
  it.each([
    ['preparing','正在准备'], ['dispatching','正在派发'], ['executing','执行中'], ['finishing','正在整理改动'],
  ] as const)('does not present old waiting text while %s',(stage,expected)=>{
    const round=turn({live:{stage,since:2600}});
    expect(progressLabel(round)).toBe(expected);
    expect(progressMessage(round)).toBe('');
    expect(extraActivity(round)).toBeUndefined();
    expect(recentActivity(round)).not.toContain('等待成员执行');
    expect(round.activity).toContain('等待成员执行');
  });

  it.each(['同一账号不允许并行，等待成员执行','已达到项目并发上限，等待成员执行',
    '同一账号正在咨询，等待成员执行','排队中'])('identifies legacy queue reason %s',message=>{
    const round=turn({phase:'waiting',message,live:undefined});
    expect(queued(round)).toBe(true);
    expect(needsHelp(round)).toBe(false);
    expect(progressMessage(round)).toBe(message);
  });

  it('relies on the queue stage rather than parsing a translated message',()=>{
    const round=turn({phase:'waiting',message:'Account busy',live:{stage:'queued',since:2500}});
    expect(progressLabel(round)).toBe('排队中');
    expect(needsHelp(round)).toBe(false);
    expect(activitySince(round,4_000_000)).toBeUndefined();
    const help=turn({phase:'waiting',live:undefined,message:'等待登录确认'});
    expect(needsHelp(help)).toBe(true);
    expect(queued(help)).toBe(false);
    expect(progressMessage(help)).toBe('等待登录确认');
  });

  it('prioritizes approvals and verification over a previous live stage',()=>{
    const consent=turn({awaitingApproval:true});
    expect(progressLabel(consent)).toBe('等待确认');
    expect(approving(consent)).toBe(true);
    expect(activitySince(consent,400000)).toBeUndefined();
    const checking=turn({phase:'checking',checkProgress:{index:1,total:3,name:'typecheck'}});
    expect(progressLabel(checking)).toBe('检查待确认');
    checking.checkProgress!.started=10000;
    expect(progressLabel(checking)).toBe('检查中');
    expect(progressMessage(checking)).toBe('');
  });

  it('keeps a distinct last activity while suppressing duplicate legacy entries',()=>{
    const legacy=turn({live:undefined,activity:['更新选中项逻辑'],message:'正在处理筛选条件'});
    expect(progressMessage(legacy)).toBe('正在处理筛选条件');
    expect(extraActivity(legacy)).toBe('更新选中项逻辑');
    expect(extraActivity({...legacy,message:'更新选中项逻辑'})).toBeUndefined();
    expect(progressMessage({...legacy,message:'等待成员执行'})).toBe('更新选中项逻辑');
    expect(activitySince(legacy,1_000_000)?.quiet).toBe(false);
  });

  it('starts the five-minute quiet interval at execution and resets on any real signal',()=>{
    let round=turn();
    expect(activitySince(round,302499)).toEqual({quiet:false,latest:undefined});
    expect(activitySince(round,302500)?.quiet).toBe(true);
    round=turn({live:{stage:'executing',since:2500,lastOutputAt:302600,lastFileAt:302700},lastToolAt:302550});
    expect(activitySince(round,302800)).toEqual({quiet:false,latest:{kind:'file',at:302700}});
    expect(activitySince(round,602700)?.quiet).toBe(true);
    round.live!.lastOutputAt=602800;
    expect(activitySince(round,602900)).toEqual({quiet:false,latest:{kind:'output',at:602800}});
    round.lastToolAt=602900;
    expect(activitySince(round,602900)?.latest?.kind).toBe('tool');
  });

  it('distinguishes observed file activity from the eventual list of changes',()=>{
    const live=turn({live:{stage:'executing',since:2500,lastFileAt:3000,lastOutputAt:5000}});
    expect(live.files).toHaveLength(0);
    expect(observedFiles(live)).toBe(true);
    expect(observedFiles({...live,phase:'failed'})).toBe(false);
    expect(observedFiles(turn({live:{stage:'executing',since:4000,lastFileAt:3000}}))).toBe(false);
  });

  it('does not attribute a signal to the wrong clock or prior invocation',()=>{
    expect(activitySince(turn({lastToolAt:1500}),4000)?.latest).toBeUndefined();
    expect(activitySince(turn({lastToolAt:25000}),4000)?.latest).toBeUndefined();
    expect(activitySince(turn(),2000)?.quiet).toBe(false);
  });

  it.each(['failed','pending','interrupted','stopped','published'] as const)(
    'ignores late live data after %s',phase=>{
      const round=turn({phase,message:'Result',ended:5000,awaitingApproval:true,
        live:{stage:'executing',since:2500,lastOutputAt:6000}});
      expect(progressLabel(round)).not.toBe('执行中');
      expect(progressLabel(round)).not.toBe('等待确认');
      expect(progressMessage(round)).toBe('Result');
      expect(activitySince(round,6000)).toBeUndefined();
    });
});

const report = (fields:Partial<GoalUsage> = {}): GoalUsage => ({
  calls:3,reported:2,tokens:1200,input:1100,output:100,cacheRead:500,
  planningCalls:1,planningTokens:200,failedCalls:1,durationMs:0,incomplete:false,
  rows:[
    {agent:'gemini',kind:'lead',stage:'planning',status:'failed',tokens:200,input:160,output:40},
    {agent:'codex',kind:'task',stage:'execution',status:'ok',input:940,output:60,tokens:1000,
      cacheRead:500,cacheInInput:true},
    {agent:'claude',kind:'repair',stage:'execution',status:'ok'},
  ],
  ...fields,
});

describe('Usage by linked stage',()=>{
  it('keeps active receipts distinct from missing reports without replacing known counts',()=>{
    const partial=report();
    const last=partial.rows[2];
    Object.assign(last,{status:'started',inFlight:true});
    expect(usageSummary(partial)).toMatchObject({tokens:1200,execution:1000,pending:1,missing:0,incomplete:false});
    expect(usageSummary({...partial,incomplete:true})).toMatchObject({pending:1,incomplete:true});
    expect(usageSummary({...partial,calls:4})).toMatchObject({pending:1,missing:1,incomplete:true});
    last.status='failed';
    expect(usageSummary(partial)).toMatchObject({pending:0,missing:1,incomplete:true});
    last.status='started';
    delete last.inFlight;
    expect(usageSummary(partial)).toMatchObject({pending:0,missing:1,incomplete:true});
  });
  it('counts failed planning, execution and a missing receipt without adding cache twice',()=>{
    expect(usageSummary(report())).toMatchObject({tokens:1200,planning:200,failedTokens:200,execution:1000,
      executionCalls:2,missing:1,incomplete:true,cacheInInput:true,duration:undefined});
  });
  it('does not derive execution tokens from incomplete totals',()=>{
    const partial=report();
    delete partial.rows[1].tokens;
    expect(usageSummary(partial).execution).toBeUndefined();
    partial.rows[1].tokens=0;
    expect(usageSummary(partial).execution).toBe(0);
    partial.rows.forEach(r=>delete r.stage);
    expect(usageSummary(partial).execution).toBeUndefined();
  });
  it('requires explicit, matching cache relationships on every contributed read',()=>{
    const partial=report();
    partial.rows[1].cacheRead=450;
    expect(usageSummary(partial).cacheInInput).toBe(false);
    partial.rows[0].cacheRead=50;
    expect(usageSummary(partial).cacheInInput).toBe(false);
    partial.rows[0].cacheInInput=false;
    expect(usageSummary(partial).cacheInInput).toBe(false);
    partial.rows[0].cacheInInput=true;
    expect(usageSummary(partial).cacheInInput).toBe(true);
  });
  it('respects an explicit planning stage even when the call kind is not lead',()=>{
    const zero=report({planningTokens:0});
    zero.rows[0].kind='meeting';
    zero.rows[0].tokens=0;
    expect(usageSummary(zero).planning).toBe(0);
    zero.rows[0].kind='lead';
    zero.rows[0].stage='execution';
    expect(usageSummary(zero).planning).toBeUndefined();
  });
});

it('uses one localized cache note in the per-turn receipt without changing the reported total',()=>{
  const prev=language();
  const round=turn({phase:'pending',calls:1,tokens:150206,includedCacheRead:140886});
  try {
    setLanguage('en');
    expect(roundUsage(round)).toBe('1 call · 150,206 Token (includes 140,886 cached)');
    expect(roundUsage({...round,calls:2})).toContain('2 calls · ');
    expect(activityLabel('验收 · npm run test')).toBe('Check · npm run test');
    expect(activityLabel('基线 · npm run build')).toBe('Baseline · npm run build');
    expect(activityLabel('验收 · git diff -- 测试.md')).toBe('Check · git diff -- 测试.md');
    expect(activityLabel('代码验收 · 自定义')).toBe('代码验收 · 自定义');
    setLanguage('zh-CN');
    expect(roundUsage(round)).toContain('150,206 Token（含缓存读取 140,886）');
    expect(activityLabel('验收 · npm run test')).toBe('验收 · npm run test');
  } finally {setLanguage(prev);}
});

it('provides matching English placeholders for progress, client activity and receipt labels',()=>{
  const dictionary={...english,...progress911};
  for (const file of ['workSessions/progress.ts','workSessions/ProgressLine.tsx','strategy/RequestUsage.tsx']) {
    const source=readFileSync('desktop/src/components/'+file,'utf8');
    for (const [,literal] of source.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const key=JSON.parse(literal);
      const text=dictionary[key];
      expect(text,key).toBeTruthy();
      expect(text.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
});
