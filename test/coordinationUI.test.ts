import { describe, expect, it } from 'vitest';
import type { Plan } from '../desktop/src/shared/types.js';
import type { CoordinationRecord, CoordinationSetup, CoordinatedTask } from '../desktop/src/shared/coordination.js';
import {
  canRepair, changes, draftOnly, initialChoice, matchesRecord, problem, required, reviewText,
} from '../desktop/src/components/coordination/model.js';

function example() {
  const plan: Plan = {
    goal:'仅显示活跃项目', summary:'保留当前项目',
    tasks:[
      {id:'rules',title:'状态规则',type:'backend',instructions:'区分等待与完成',dependsOn:[]},
      {id:'switch',title:'筛选界面',type:'frontend',instructions:'添加开关',dependsOn:['rules']},
    ],
  };
  const setup: CoordinationSetup = {
    projectKey:'project',base:'base',ref:'main',revision:'opaque',permission:'每次询问',reasons:{},
    members:[
      {id:'codex',label:'Codex',fingerprint:'cx',engine:'native',resume:'native',liveInput:true},
      {id:'claude',label:'Claude',fingerprint:'cc',engine:'native',resume:'native'},
    ],
    sessions:[
      {id:'one',member:'codex',title:'无候选'},
      {id:'two',member:'codex',title:'已有轮次',lastId:'last'},
      {id:'three',member:'codex',title:'保留版本',candidateId:'v1'},
      {id:'four',member:'codex',title:'已变更',blocked:'账号已变更'},
    ],
    suggested:{
      afterFirst:true,combine:true,minutes:30,callLimit:4,
      tasks:[
        {taskId:'rules',title:'状态规则',member:'codex',liveInput:true},
        {taskId:'switch',title:'筛选界面',member:'claude'},
      ],
    },
  };
  const choice = initialChoice(setup,plan);
  return {plan,setup,choice,first:choice.tasks[0]!,second:choice.tasks[1]!,issue:()=>problem(plan,setup,choice)};
}
function done() {
  const {choice} = example();
  const task:CoordinatedTask = {
    taskId:'rules',sessionId:'one',phase:'pending',message:'保密材料',
    round:{taskId:'rules',phase:'pending',id:'v1',head:'commit1',started:12,prompt:'保密材料',answer:'保密材料',
      verification:'failed',checks:[],activity:['保密材料'],message:'保密材料',files:['保密材料']},
  };
  const record:CoordinationRecord = {
    grant:{...choice,revision:'opaque',base:'base',ref:'main',projectKey:'project',id:'coord',goal:'活跃项目',
      messageId:'plan',conversationId:'lead',expiresAt:1000,
      tasks:choice.tasks.map(t=>({...t,label:t.member,fingerprint:'保密材料',prompt:'保密材料',reason:'保密材料'}))},
    tasks:[task],started:12,ended:38,phase:'completed',message:'保密材料',calls:2,
  };
  return {task,record};
}

describe('Lead coordination scope',()=>{
  it('never preselects live guidance, even when a suggestion carries it',()=>{
    const {choice,first,second,issue,setup} = example();
    expect(first.liveInput).toBeUndefined();
    first.liveInput = true;
    expect(issue()).toBeUndefined();
    expect(changes(setup,choice).join('')).toContain('实时补充');
    second.liveInput = true;
    expect(issue()).toContain('无法使用实时补充');
  });
  it('protects the original prerequisite and refuses removal, duplication and reordering',()=>{
    const {plan,choice,first,second,issue} = example();
    expect(required(plan,choice,first)).toBe(true);
    expect(required(plan,choice,second)).toBe(false);
    choice.afterFirst=false;
    expect(issue()).toContain('前置');
    choice.afterFirst=true;
    choice.tasks=[first,first];
    expect(issue()).toContain('顺序');
    choice.tasks=[second,first];
    expect(issue()).toContain('前置');
    choice.tasks=[second];
    choice.afterFirst=choice.combine=false;
    expect(issue()).toContain('前置');
    choice.tasks=[first];
    expect(issue()).toBeUndefined();
    choice.tasks=[];
    expect(issue()).toContain('一到两项');
  });
  it('honors both the dependency graph and host-enforced serialization',()=>{
    const {setup,choice,plan,issue} = example();
    setup.suggested.afterFirst=false;
    expect(initialChoice(setup,plan).afterFirst).toBe(true);
    plan.tasks[1]!.dependsOn=[];
    setup.forcedSequence='文件重叠';
    expect(initialChoice(setup,plan).afterFirst).toBe(true);
    choice.afterFirst=false;
    expect(issue()).toBe('文件重叠');
  });
  it('allows two separate sessions with one member but requires a blank dependent session',()=>{
    const {first,second,issue} = example();
    second.sessionId='one';
    expect(issue()).toContain('不匹配');
    second.member='codex';
    first.sessionId='two';
    expect(issue()).toBeUndefined();
    first.sessionId='one';
    expect(issue()).toContain('同一');
    for(const id of ['two','three']){
      second.sessionId=id;
      expect(issue()).toContain('空会话');
    }
    second.sessionId='four';
    expect(issue()).toContain('账号已变更');
  });
  it('validates both limits, task count and title before opening approval',()=>{
    const {choice,first,issue,setup,plan} = example();
    for(const n of [0,1,2.5,13,NaN]){
      choice.callLimit=n;
      expect(issue()).toContain('调用上限');
    }
    choice.callLimit=12;
    for(const n of [4,5.5,181]){
      choice.minutes=n;
      expect(issue()).toContain('时长');
    }
    choice.minutes=180;
    first.title=' '.repeat(3);
    expect(issue()).toContain('标题');
    first.title='字'.repeat(121);
    expect(issue()).toContain('标题');
    first.title='字'.repeat(120);
    expect(issue()).toBeUndefined();
    setup.suggested.tasks[0]!.title='旧名称';
    expect(changes(setup,choice)[0]).toContain('旧名称');
    plan.tasks.push({...plan.tasks[0]!,id:'extra'});
    expect(issue()).toContain('一到两项');
  });
  it('only allows a missing Git base for explicitly draft-only preflights',()=>{
    const {plan,setup,choice,issue} = example();
    setup.base='';
    expect(issue()).toContain('基线');
    setup.blocked='只能保存草稿';
    expect(issue()).toBe(setup.blocked);
    const draft = {...setup,draftOnly:true};
    expect(draftOnly(draft)).toBe(true);
    expect(problem(plan,draft,choice)).toBeUndefined();
    draft.revision='';
    expect(problem(plan,draft,choice)).toContain('基线');
  });
});

describe('Lead progress identity and evidence',()=>{
  it('matches the exact project, conversation, plan and authorization',()=>{
    const {record} = done();
    const props={messageId:'plan',conversationId:'lead'};
    expect(matchesRecord(record,props,'coord','project')).toBe(true);
    expect(matchesRecord(record,props,'other')).toBe(false);
    expect(matchesRecord(record,props,'coord','other')).toBe(false);
    expect(matchesRecord(record,{...props,conversationId:'other'})).toBe(false);
    expect(matchesRecord(record,{...props,messageId:'other'})).toBe(false);
  });
  it('requires a finished record and failed round or failed check in an existing session',()=>{
    const {record,task} = done();
    expect(canRepair(record,task)).toBe(true);
    expect(canRepair({...record,ended:undefined},task)).toBe(false);
    expect(canRepair({...record,phase:'running'},task)).toBe(false);
    expect(canRepair(record,{...task,sessionId:undefined})).toBe(false);
    expect(canRepair(record,{...task,round:undefined})).toBe(false);
    task.round!.verification='passed';
    expect(canRepair(record,task)).toBe(false);
    task.round!.phase='failed';
    expect(canRepair(record,task)).toBe(true);
  });
  it('sends only a bounded, version-specific assessment prompt without private messages',()=>{
    const {record} = done();
    record.combination={id:'comb',phase:'pending',stale:true,verification:'passed',head:'outdated',
      inputs:['v1','v2'],heads:['h1','h2'],overlaps:[],checks:[],files:[],message:'保密材料'};
    const text=reviewText(record);
    expect(text).toContain('commit1');
    expect(text).toContain('检查失败');
    expect(text).toContain('已过期');
    expect(text).not.toMatch(/保密材料|检查通过/);
    record.grant.goal='字'.repeat(12000);
    expect(reviewText(record).length).toBeLessThanOrEqual(8000);
  });
});
