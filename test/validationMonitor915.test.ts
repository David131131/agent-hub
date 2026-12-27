import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeChecks } from '../desktop/electron/workSessions/validationMonitor.js';
import { offerInteractions, validationPlan } from '../src/core/validation915/plan.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';

afterEach(()=>vi.restoreAllMocks());
function setup() {
  const base=100000;
  let now=base;
  vi.spyOn(Date,'now').mockImplementation(()=>now);
  const round:WorkRound={id:'20261203-060520-abcd',phase:'running',taskId:'work',prompt:'播放器',message:'',
    activity:[],files:[],checks:[],started:base,live:{stage:'executing',since:base},
    validation:{mode:'smart',scope:'standard',checks:0}};
  const notify=vi.fn(), state=observeChecks(round,true,notify);
  state.watch(true);
  const item={key:'e'.repeat(64),kind:'test',result:'passed'} as const;
  const check=()=>{now+=12500;state.tool('command');state.complete(item)};
  const repeat=()=>{for(let i=0;i<4;i++)check()};
  return {state,notify,round,check,repeat,item};
}
describe('native self-check observer',()=>{
  it('suggests only based on concrete repeated evidence, never stores a command key',()=>{
    const {state,round,repeat,check,notify,item}=setup();
    state.complete(item);
    expect(round.validation?.checks).toBe(0);
    repeat();
    expect(round.validation?.repeat?.level).toBe('repeat');
    check();check();
    expect(round.validation).toMatchObject({checks:6,repeat:{count:6,result:'passed',level:'wrap'}});
    expect(notify).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(round)).not.toContain(item.key);
    expect(round.phase).toBe('running');
  });
  it.each(['lost-watch','different-tool','file-change','missing-end','steer','approval','assistance'] as const)(
    'invalidates previous evidence on %s',reason=>{
      const {state,round,check,repeat}=setup();
      repeat();expect(round.validation?.repeat).toBeTruthy();
      switch(reason){
        case 'lost-watch': state.watch(false);break;
        case 'different-tool': state.tool('read');break;
        case 'file-change':state.reset();break;
        case 'missing-end':state.tool('command');break;
        case 'steer':round.guidance=[{id:'other',text:'pause here',status:'received',at:Date.now()}];break;
        case 'approval':round.awaitingApproval=true;check();round.awaitingApproval=false;break;
        case 'assistance':round.phase='waiting';check();round.phase='running';break;
      }
      check();check();
      expect(round.validation?.repeat).toBeUndefined();
    });
  it('ignores events without a valid command or after termination',()=>{
    const {state,round,check,item}=setup();
    state.tool('command');state.complete({...item,key:'private command'});
    round.ended=Date.now();check();
    expect(round.validation?.checks).toBe(0);
  });
});
it('separates offers, approvals and actually available coverage',()=>{
  const text='做一个网页音乐播放器，支持音量、收藏和搜索';
  expect(offerInteractions({enabled:true},text,[])).toBe(true);
  expect(offerInteractions({enabled:false},text,[])).toBe(false);
  expect(offerInteractions({enabled:true,mode:'native'},text,[])).toBe(false);
  expect(offerInteractions({enabled:true,browserChecks:false},text,[])).toBe(false);
  expect(validationPlan(text,{enabled:true},{extended:true},[]).advice.coverage).not.toContain('抽查');
  expect(validationPlan(text,{enabled:true},{extended:true,page:true},[]).advice.coverage).toContain('抽查音量');
  expect(validationPlan(text,{enabled:true},{extended:true,page:true},['efficient-validation']).advice.coverage).toBe('');
  expect(validationPlan(text,{enabled:true,mode:'native'},{page:true},[]).advice.coverage).toBe('');
  expect(validationPlan('反复运行看是否偶发',{enabled:true},{},[]).observe).toBe(false);
});
