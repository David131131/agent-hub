import { describe, expect, it } from 'vitest';
import type { CoordinationChoice, CoordinationSetup, LeadStrategy } from '../desktop/src/shared/coordination.js';
import type { Plan } from '../desktop/src/shared/types.js';
import { changes, initialChoice, manualChoice, problem } from '../desktop/src/components/coordination/model.js';
import { assignOwner, minimumCalls, selectStrategy, unavailable } from '../desktop/src/components/strategy/model.js';

function sample(recommended:LeadStrategy='solo', n=3) {
  const plan:Plan={goal:'filter',summary:'ordered',tasks:Array.from({length:n},(_,i)=>({
    id:'t'+i,title:'task '+i,type:'backend',instructions:'implement',acceptance:'check '+i,
    dependsOn:i && recommended!=='parallel'?['t'+(i-1)]:[],
  }))};
  const setup:CoordinationSetup={
    projectKey:'p',revision:'r',ref:'main',base:'abc',remaining:10,reasons:{},permission:'ask',
    strategy:{recommended,reason:'linked',primary:'codex',skills:['team']},
    members:[
      {id:'codex',label:'Codex',fingerprint:'c',engine:'native',resume:'native',liveInput:true},
      {id:'claude',label:'Claude',fingerprint:'a',engine:'native',resume:'history'},
      {id:'gemini',label:'Gemini',fingerprint:'g',engine:'hub',resume:'history'},
    ],
    suggested:{tasks:plan.tasks.map((task,i)=>({taskId:task.id,title:task.title,
      member:i?'claude':'codex',sessionId:i?'second':'existing'})),
      afterFirst:false,combine:n===2,minutes:30,callLimit:8,tokenAlert:5120},
    sessions:[{id:'existing',member:'codex',title:'current'},{id:'second',member:'claude',title:'second'}],
  };
  return {setup,plan};
}

describe('Lead strategy authorization',()=>{
  it.each(['solo','review'] as const)('retains every requirement in %s while charging one initial dispatch',mode=>{
    const {plan,setup}=sample(mode,8);
    setup.forcedSequence='shared files';
    const selected=initialChoice(setup,plan);
    selected.callLimit=1;
    expect(selected.strategy).toBe(mode);
    expect(selected.autonomy).toBeUndefined();
    expect(selected.tasks.map(t=>t.taskId)).toEqual(plan.tasks.map(t=>t.id));
    expect(selected.tasks.every(t=>t.member==='codex')).toBe(true);
    expect(selected.tasks[0].sessionId).toBe('existing');
    expect(selected.tasks.slice(1).every(t=>!t.sessionId && !t.liveInput)).toBe(true);
    expect(minimumCalls(selected)).toBe(1);
    expect(problem(plan,setup,selected)).toBeUndefined();
    const invalid:((s:CoordinationChoice)=>void)[]=[
      s=>s.tasks.pop(),s=>s.tasks.reverse(),s=>s.tasks[1].member='claude',
      s=>s.tasks[1].liveInput=true,s=>s.tasks[1].sessionId='second',
      s=>s.combine=true,s=>s.afterFirst=true,s=>s.callLimit=0,s=>s.autonomy=manualChoice(setup,plan).autonomy,
    ];
    for (const mutate of invalid) {
      const changed=structuredClone(selected);
      mutate(changed);
      expect(problem(plan,setup,changed)).toBeTruthy();
    }
  });
  it('requires a supported native owner throughout continuation, with no backup handoff',()=>{
    const {setup,plan}=sample('continue');
    const choice=initialChoice(setup,plan);
    expect(choice.strategy).toBe('continue');
    expect(choice.autonomy).toMatchObject({backups:[],handoffs:0});
    expect(minimumCalls(choice)).toBe(3);
    choice.tasks[2].liveInput=true;
    expect(problem(plan,setup,choice)).toBeUndefined();
    expect(problem(plan,setup,assignOwner(choice,'claude'))).toBeTruthy();
    expect(problem(plan,setup,assignOwner(choice,'gemini'))).toBeTruthy();
    choice.autonomy!.handoffs=1;choice.autonomy!.backups=['claude'];
    expect(problem(plan,setup,choice)).toBeTruthy();
    setup.members[0].blocked='disabled';
    expect(unavailable(setup,plan,'continue')).toBeTruthy();
  });
  it('supports one native stage and keeps manual continuous work when no member can resume',()=>{
    const {setup,plan}=sample('solo',1);
    const selected=initialChoice(setup,plan,true);
    expect(selected.strategy).toBe('continue');
    expect(selected.afterFirst).toBe(false);
    expect(problem(plan,setup,selected)).toBeUndefined();
    setup.members[0].resume='history';
    const fallback=initialChoice(setup,plan,true);
    expect(fallback.strategy).toBeUndefined();
    expect(fallback.autonomy).toBeDefined();
  });
  it('keeps a multi-owner continuous plan manual and avoids phantom sessions when switching',()=>{
    const {setup,plan}=sample('continue',2);
    const manual=initialChoice(setup,plan,true);
    expect(manual.strategy).toBeUndefined();
    expect(manual.autonomy).toBeDefined();
    expect(manual.tasks.map(t=>t.member)).toEqual(['codex','claude']);
    const selected=selectStrategy(setup,manualChoice(setup,plan),'continue');
    expect(selected.tasks.map(t=>t.sessionId)).toEqual(['existing',undefined]);
    setup.strategy!.reason='assigned';
    expect(changes(setup,selected,plan).join(' ')).not.toContain('改为新建会话');
  });
  it('preserves assigned members, old setups and manually reduced task lists',()=>{
    const {setup,plan}=sample('solo',2);
    setup.strategy!.reason='assigned';
    const choice=initialChoice(setup,plan,true);
    expect(choice.strategy).toBeUndefined();
    expect(choice.tasks.map(t=>t.member)).toEqual(['codex','claude']);
    choice.tasks.pop();
    const strategy=selectStrategy(setup,choice,'solo');
    expect(strategy.tasks).toHaveLength(2);
    expect(choice.tasks).toHaveLength(1);
    delete setup.strategy;
    expect(initialChoice(setup,plan).strategy).toBeUndefined();
    expect(problem(plan,setup,strategy)).toBeTruthy();
  });
  it('removes the previous owner’s live input and session when selecting a new member',()=>{
    const {setup,plan}=sample();
    const selected=initialChoice(setup,plan);
    selected.tasks[0].liveInput=true;
    const next=assignOwner(selected,'claude');
    expect(next.tasks.every(t=>t.member==='claude' && !t.liveInput && !t.sessionId)).toBe(true);
    expect(selected.tasks[0].sessionId).toBe('existing');
    expect(next.tokenAlert).toBe(5120);
  });
  it('requires two independent tasks and different members for parallel work',()=>{
    const {setup,plan}=sample('parallel',2);
    const selected=initialChoice(setup,plan);
    expect(minimumCalls(selected)).toBe(2);
    expect(selected.strategy).toBe('parallel');
    expect(problem(plan,setup,selected)).toBeUndefined();
    expect(problem(plan,setup,assignOwner(selected,'codex'))).toBeTruthy();
    expect(problem(plan,setup,{...selected,afterFirst:true})).toBeTruthy();
    setup.forcedSequence='shared files';
    expect(problem(plan,setup,selected)).toBeTruthy();
    delete setup.forcedSequence;
    plan.tasks[1].dependsOn=['t0'];
    expect(problem(plan,setup,selected)).toBeTruthy();
    expect(initialChoice(setup,plan).strategy).toBeUndefined();
  });
});
