import { describe, expect, it } from 'vitest';
import type { ValidationProgress, ValidationSummary } from '../src/core/validationPolicy.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { reminder, selfUsage, suggestFork } from '../desktop/src/components/efficiency/model.js';

const repeat:ValidationProgress={kind:'typecheck',level:'repeat',result:'passed',count:4};
const validation:ValidationSummary={mode:'smart',scope:'standard',checks:4,repeat};
const running:WorkRound={
  id:'now',taskId:'task',phase:'running',prompt:'Test',message:'',started:100,
  activity:[],files:[],checks:[],live:{stage:'executing',since:100},validation,
};

describe('Validation reminder evidence',()=>{
  it('uses the supplied decision and completed checks, never a timer or a command string',()=>{
    expect(reminder(running)).toEqual(repeat);
    const failed={...repeat,result:'failed'} as const;
    expect(reminder({...running,validation:{...validation,scope:'investigation',repeat:failed}})).toEqual(failed);
    const wrap={...repeat,level:'wrap',count:6} as const;
    expect(reminder({...running,validation:{...validation,checks:7,repeat:wrap}})).toEqual(wrap);
    expect(reminder({...running,validation:{...validation,checks:7,repeat:{...wrap,result:'failed'}}})).toBeUndefined();
    expect(reminder({...running,activity:Array(30).fill('npm test'),validation:undefined})).toBeUndefined();
    expect(reminder({...running,validation:{...validation,checks:500,repeat:undefined}})).toBeUndefined();
    expect(reminder({...running,validation:{...validation,mode:'native'}})).toBeUndefined();
    expect(reminder({...running,validation:{...validation,repeat:{...repeat,level:'observe'}}})).toBeUndefined();
  });

  it.each([1,0,-1,2.5,5,NaN,Infinity])('ignores an inconsistent count of %s',count=>{
    expect(reminder({...running,validation:{...validation,repeat:{...repeat,count}}})).toBeUndefined();
  });

  it('does not prompt during approval, queueing, finishing or after execution',()=>{
    const patches:Partial<WorkRound>[]=[
      {live:undefined},{guidance:[{id:'g',at:100,text:'note',status:'sending'}]},
      {guidance:[{id:'g',at:100,text:'note',status:'sending'},{id:'new',at:101,text:'ok',status:'received'}]},
      {awaitingApproval:true},{ended:101},{phase:'confirming'},{phase:'stopping'},{phase:'waiting'},
      {phase:'pending'},{phase:'checking'},{phase:'failed'},{phase:'interrupted'},{phase:'stopped'},
      {live:{stage:'queued',since:100}},{live:{stage:'finishing',since:100}},
    ];
    for(const patch of patches) expect(reminder({...running,...patch})).toBeUndefined();
    expect(reminder({...running,live:{stage:'executing',since:100}})).toEqual(repeat);
  });
});

describe('Validation receipts',()=>{
  it('uses only the reported phase and the corresponding round, even when local checks exist',()=>{
    expect(selfUsage({...validation,local:12,extended:true})).toBeUndefined();
    for(const method of ['reported','estimated'] as const) {
      const self={method,tokens:17,total:85};
      expect(selfUsage({...validation,self})).toEqual({...self,fraction:0.2});
    }
  });

  it('distinguishes zero from missing usage and suppresses invalid percentages',()=>{
    const phase=(tokens:number,total:number)=>selfUsage({...validation,self:{tokens,total,method:'reported'}});
    expect(phase(0,100)?.fraction).toBe(0);
    expect(phase(0,0)).toEqual({method:'reported',total:0,tokens:0,fraction:undefined});
    for(const [part,whole] of [[1,0],[8,7],[-1,9],[NaN,5],[1,Infinity],[1,1.5]]) {
      expect(phase(part,whole)).toBeUndefined();
    }
  });
});

describe('Summary suggestion inside a single session',()=>{
  function candidate(id:string,inputTokens:number):WorkRound {
    return {...running,id,head:'head-'+id,phase:'pending',canReview:true,ended:101,inputTokens,continuity:'verified'};
  }
  const a={...candidate('a',12000),continuity:'new'} as const;
  const b=candidate('b',15000);
  const c=candidate('c',19000);
  const history=[a,b,c];
  it('stops at the displayed id and skips local rechecks',()=>{
    expect(suggestFork(c,[a,b,{...running,revalidatedFrom:'b'},c,running])).toBe(true);
    expect(suggestFork(b,history)).toBe(false);
    expect(suggestFork(c,[a,b])).toBe(false);
    expect(suggestFork(c)).toBe(false);
    expect(suggestFork({...c,head:'changed'},history)).toBe(false);
    expect(suggestFork({...c,inputTokens:999999},history)).toBe(false);
    expect(suggestFork({...c,canReview:false},history)).toBe(false);
  });

  it('does not infer input growth from a round total, failed run or unverified continuity',()=>{
    const missing:Partial<WorkRound>[]=[
      {inputTokens:undefined,tokens:155555},{phase:'failed'},{ended:undefined},
      {continuity:'unverified'},{continuity:'history'},{continuity:undefined},
      {inputTokens:19001},{inputTokens:12000},
    ];
    for(const patch of missing) expect(suggestFork(c,[a,{...b,...patch},c])).toBe(false);
    expect(suggestFork(c,[candidate('d',17000),candidate('e',18000),c])).toBe(false);
  });
});
