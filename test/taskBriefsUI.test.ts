import {describe, expect, it} from 'vitest';
import type { Delivery } from '../desktop/src/shared/types.js';
import type { WorkSession, WorkState } from '../desktop/src/shared/workSessions.js';
import type { UsageRecord } from '../src/core/usage.js';
import { usageTotals } from '../src/core/usage.js';
import { checkCounts, deliveryNext, excerpt, instructionPreview, roundNext } from '../desktop/src/components/briefs/model.js';
import { hasDetails, usageDetails, validAlert } from '../desktop/src/components/briefs/usage.js';
import { forkRequest } from '../desktop/src/components/workSessions/model.js';

const filler=Array.from({length:40},(_,i)=>'读取第 '+i+' 个模块，核对现有交互细节。').join('\n');
function fixture(){
  const session:WorkSession={
    id:'s',title:'过滤功能',updated:1,draft:'原有草稿',candidateId:'first',
    member:{id:'codex',label:'Codex',fingerprint:'cx',engine:'native',resume:'native'},
    rounds:[{taskId:'work',id:'first',prompt:'搜索',message:'正在等测试',phase:'pending',head:'v1',
      started:1,ended:2,canReview:true,verification:'failed',checks:[],files:['a.ts'],activity:[]}],
  };
  const state:WorkState={projectKey:'local',revision:1,sessions:[session],members:[{...session.member}]};
  return {state,session,round:session.rounds[0]!};
}

describe('work replies',()=>{
  it('keeps short, ambiguous and fenced code answers whole',()=>{
    expect(excerpt('已添加项目搜索。')).toBeUndefined();
    expect(excerpt(filler)).toBeUndefined();
    expect(excerpt('已支持项目搜索。\n'+filler+'\n```ts\nconst x=1;\n```')).toBeUndefined();
  });
  it('extracts actual delivery lines and keeps remaining steps without copying the log',()=>{
    const brief=excerpt('## 做了什么\n支持项目筛选。\n## 分工与改动\n'+filler+
      '\n## 还没做什么 / 存在的问题\n桌面端未验证\n## 建议下一步\n手动试用。');
    expect(brief).toContain('支持项目筛选。');
    expect(brief).toContain('桌面端未验证');
    expect(brief).toContain('手动试用。');
    expect(brief).not.toContain('第 39');
  });
  it('keeps failures, authorization instructions and requests for assistance visible',()=>{
    const brief=excerpt(filler+'\n已添加搜索。\n检查失败\n权限确认：\n仅在本地继续。\n等待协助。\n能否登录？');
    for(const line of ['已添加搜索','检查失败','权限确认','仅在本地继续','等待协助','能否登录']) expect(brief).toContain(line);
    expect(brief).not.toContain('读取第 0');
  });
  it('falls back to the full text when a risk section itself is long',()=>{
    expect(excerpt('已完成。\n## 已知风险\n'+filler)).toBeUndefined();
  });
  it('folds long instructions at a readable first line without breaking a surrogate pair',()=>{
    expect(instructionPreview('原样保留')).toBeUndefined();
    expect(instructionPreview('目标\n'+filler)).toBe('目标');
    expect(instructionPreview('字'.repeat(95)+'👌'+filler)).toBe('字'.repeat(95)+'…');
  });
  it('keeps missing evidence and skipped checks separate from passing checks',()=>{
    const d:Delivery={published:false,outcome:'pending',verification:{status:'unverified',
      baseline:[],checks:[{name:'build',state:'skipped'},{name:'check',state:'passed'}],files:[],repairs:[]}};
    expect(checkCounts(d.verification.checks)).toEqual({passed:1,skipped:1,failed:0,existing:0});
    expect(deliveryNext(d)).toContain('手动验证');
    d.verification.status='passed';
    expect(deliveryNext(d)).toContain('审阅');
    d.outcome='reverted';
    expect(deliveryNext(d)).toBeUndefined();
    const {round}=fixture();
    expect(roundNext(round,true)).toContain('失败');
    expect(roundNext({...round,verification:'passed'},false)).toBeUndefined();
  });
});

describe('reported counters and reminders',()=>{
  const row:UsageRecord={agent:'codex',start:1,result:'ok',kind:'task',tokens:123,
    tokenUsage:{scope:'turn',input:100,output:23,cacheRead:70,cacheInInput:true,reasoning:12,reasoningInOutput:true}};
  it('keeps included cache and reasoning as sub-items without inflating totals',()=>{
    expect(usageDetails(row.tokenUsage).map(v=>v.note)).toEqual([undefined,'已计入输入',undefined,undefined,'已计入输出']);
    expect(usageTotals([row]).tokens).toBe(123);
  });
  it('distinguishes explicit zero from missing or unknown scope',()=>{
    expect(hasDetails({...row,tokenUsage:{scope:'unknown'}})).toBe(false);
    expect(hasDetails({...row,tokenUsage:{scope:'unknown',input:0}})).toBe(true);
    expect(usageDetails({scope:'unknown',cacheRead:1})[1]!.note).toContain('未报告');
    expect(usageDetails().every(v=>v.amount===undefined)).toBe(true);
    expect(usageDetails({scope:'request',cacheRead:1,cacheInInput:false})[1]!.note).toBe('未计入输入');
  });
  it('validates integer reminders including zero for off',()=>{
    expect([0,1,1e9].every(validAlert)).toBe(true);
    expect([-1,1e9+1,NaN,0.2,Infinity].some(validAlert)).toBe(false);
  });
});

describe('fresh native session from a specific candidate',()=>{
  it('only carries identity and version information into a draft request',()=>{
    const {state,session}=fixture();
    expect(forkRequest(state,session)).toEqual({type:'fork',projectKey:'local',fingerprint:'cx',id:'s',candidateId:'first',head:'v1'});
    expect(session.draft).toBe('原有草稿');
  });
  it('rejects unconfirmed or stale identity, unsupported engines, groups and a second fork',()=>{
    const {state,session}=fixture();
    const blocked=(patch:Partial<WorkState>)=>expect(forkRequest({...state,...patch},session)).toBeUndefined();
    for(const member of [{fingerprint:'new'},{engine:'hub' as const},{resume:'history' as const},{blocked:'失效'}])
      blocked({members:[{...session.member,...member}]});
    blocked({groups:[{id:'g',ids:['s','t'],tasks:['a','b'],starting:[null,null],afterFirst:false}]});
    blocked({warning:'断线'});
    blocked({busy:'协调中'});
    expect(forkRequest(state,{...session,forkedFrom:{sessionId:'a',candidateId:'b',head:'c'}})).toBeUndefined();
  });
  it('requires a finished pending head on the latest round',()=>{
    const {state,session,round}=fixture();
    for(const patch of [{phase:'checking' as const},{phase:'published' as const},{ended:undefined},{head:undefined},
      {id:'other'},{canReview:false}]){
      expect(forkRequest(state,{...session,rounds:[{...round,...patch}]})).toBeUndefined();
    }
  });
});
