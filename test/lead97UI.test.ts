import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { english } from '../desktop/src/i18n/strings.js';
import { lead97 } from '../desktop/src/i18n/lead97.js';
import { language, setLanguage } from '../desktop/src/i18n/index.js';
import type { CoordinationRecord } from '../desktop/src/shared/coordination.js';
import { reviewText, taskLabel } from '../desktop/src/components/coordination/model.js';
import { assignmentReceipt, criterionState, offerFor, validAssignment, type Assignment, type Criterion }
  from '../desktop/src/components/coordination/guidance.js';

const action:Assignment={type:'reassign',id:'delegation',taskId:'filter',revision:'ticket',member:'claude',fingerprint:'cc'};
const criterion:Criterion={taskId:'filter',state:'checksPassed',head:'h1',passed:2,total:2};
function snapshot(): CoordinationRecord {
  return {
    grant:{projectKey:'project',revision:'rev',id:'delegation',conversationId:'chat',messageId:'plan',
      ref:'main',base:'base',goal:'筛选',afterFirst:false,combine:false,minutes:30,callLimit:2,expiresAt:1234,
      tasks:[{taskId:'filter',title:'筛选',member:'codex',fingerprint:'cx',label:'Codex',prompt:'private',reason:'test'}]},
    tasks:[{taskId:'filter',sessionId:'source',phase:'pending',message:'test',evidence:'current',
      round:{id:'run',taskId:'filter',head:'h1',phase:'pending',prompt:'private',started:1,message:'',
        files:[],checks:[],activity:[]}}],
    phase:'completed',started:1,ended:2,calls:1,message:'',
    advice:{strategy:'single',signals:[],criteria:[criterion],offers:[
      {taskId:'filter',revision:'ticket',text:'reviewed',members:[
        {id:'claude',label:'Claude',fingerprint:'cc',resume:'native',engine:'native'}]},
    ]},
  };
}

describe('Evidence is tied to one working version',()=>{
  it('does not report automated success for missing, unconfirmed or outdated evidence',()=>{
    const r=snapshot();
    expect(criterionState(r,criterion)).toBe('checksPassed');
    expect(criterionState(r,{...criterion,total:3})).toBe('unchecked');
    expect(criterionState(r,{...criterion,passed:0,total:0})).toBe('unchecked');
    expect(criterionState(r,{...criterion,head:undefined})).toBe('unchecked');
    expect(criterionState(r,{...criterion,head:'another'})).toBe('outdated');
    r.tasks[0].round!.verification='failed';
    expect(criterionState(r,criterion)).toBe('unchecked');
    r.tasks[0].round!.verification='passed';
    r.tasks[0].evidence='unknown';
    expect(criterionState(r,criterion)).toBe('unchecked');
    expect(criterionState(r,{...criterion,state:'waiting',head:undefined,passed:0,total:0})).toBe('waiting');
    r.tasks[0].evidence='stale';
    expect(criterionState(r,criterion)).toBe('outdated');
    expect(offerFor(r,'filter')).toBeUndefined();
  });
  it('does not pass on stale check results in an independent review draft',()=>{
    const r=snapshot();
    r.tasks[0].round!.verification='passed';
    const fresh=reviewText(r);
    r.tasks[0].evidence='stale';
    expect(reviewText(r)).toContain('版本未核实');
    expect(reviewText(r)).not.toContain('检查通过');
    expect(reviewText(r)).not.toBe(fresh);
  });
  it('distinguishes the combined version and does not use it after it expires',()=>{
    const r=snapshot();
    r.combination={id:'pair',head:'h2',phase:'pending',message:'',inputs:['run','two'],heads:['h1','other'],
      overlaps:[],files:[],checks:[]};
    const combined={...criterion,head:'h2'};
    expect(criterionState(r,combined)).toBe('checksPassed');
    r.combination.stale=true;
    expect(criterionState(r,combined)).toBe('outdated');
    expect(criterionState(r,criterion)).toBe('checksPassed');
  });
});

describe('Reassignment draft receipt',()=>{
  it('binds the exact reviewed offer, project, original session, candidate and recipient',()=>{
    const initial=snapshot();
    expect(validAssignment(initial,snapshot(),action)).toBe(true);
    const mutations: ((r:CoordinationRecord)=>void)[]=[
      r=>r.grant.base='new-base',r=>r.grant.ref='other-branch',r=>r.grant.tasks=[],
      r=>r.grant.projectKey='other',r=>r.grant.messageId='other',r=>r.grant.conversationId='other',
      r=>r.grant.id='other',r=>r.grant.revision='later',r=>r.grant.tasks[0].fingerprint='other',
      r=>r.tasks[0].round!.head='new',r=>r.tasks[0].sessionId='other',r=>r.tasks[0].phase='discarded',
      r=>r.advice!.offers![0].revision='new',r=>r.advice!.offers![0].text='different',
      r=>r.advice!.offers![0].members[0].fingerprint='changed',
      r=>r.advice!.offers![0].members[0].blocked='offline',r=>r.advice=undefined,
    ];
    for(const mutate of mutations) {
      const changed=snapshot();
      mutate(changed);
      expect(validAssignment(initial,changed,action)).toBe(false);
      expect(validAssignment(changed,initial,action)).toBe(false);
    }
  });
  it('accepts only a distinct session for the confirmed member and suppresses a second offer',()=>{
    const r=snapshot();
    expect(assignmentReceipt(r,action)).toBeUndefined();
    r.tasks[0].reassigned={member:'claude',sessionId:'source'};
    expect(assignmentReceipt(r,action)).toBeUndefined();
    r.tasks[0].reassigned={member:'codex',sessionId:'other'};
    expect(assignmentReceipt(r,action)).toBeUndefined();
    r.tasks[0].reassigned={member:'claude',sessionId:'new-draft'};
    expect(assignmentReceipt(r,action)?.sessionId).toBe('new-draft');
    expect(offerFor(r,'filter')).toBeUndefined();
  });
});

it('changes task status language at render time and has translated labels with matching placeholders',()=>{
  const initial=language();
  try {
    setLanguage('en');
    expect(taskLabel('running')).toBe(english['执行中']);
    setLanguage('zh-CN');
    expect(taskLabel('running')).toBe('执行中');
  } finally { setLanguage(initial); }
  for (const name of ['CoordinationCard','CoordinationPlan','CoordinationProgress','LeadGuidance','ReassignDraft','Details']) {
    const src=readFileSync('desktop/src/components/coordination/'+name+'.tsx','utf8');
    for (const [,literal] of src.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const key=JSON.parse(literal);
      const text=lead97[key] || english[key];
      expect(text,key).toBeTruthy();
      expect(text.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
});
