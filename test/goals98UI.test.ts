import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalInbox } from '../desktop/electron/goalNotifications/index.js';
import { goalInboxStore, type InboxPorts } from '../desktop/electron/goalNotifications/store.js';
import { initialChoice, problem } from '../desktop/src/components/coordination/model.js';
import { controls, enableGoal } from '../desktop/src/components/goals/policy.js';
import { goals98 } from '../desktop/src/i18n/goals98.js';
import { english } from '../desktop/src/i18n/strings.js';
import type { GoalNotice, GoalProgress } from '../desktop/src/shared/goals.js';
import type { CoordinationSetup } from '../desktop/src/shared/coordination.js';
import type { Plan } from '../desktop/src/shared/types.js';

const desktop=vi.hoisted(()=>({
  dir:'',supported:true,
  shown:[] as {title:string;body:string;click:()=>void}[],
}));
vi.mock('../desktop/node_modules/electron/index.js',()=>({
  app:{getPath:()=>desktop.dir},
  Notification:class {
    static isSupported(){return desktop.supported;}
    click=()=>{};
    constructor(readonly options:{title:string;body:string}){}
    once(_:string,fn:()=>void){this.click=fn;}
    removeListener(){}
    close(){}
    show(){desktop.shown.push({...this.options,click:this.click});}
  },
}));

const notice:GoalNotice={
  id:'one',projectKey:'project',dir:'/private/project',conversationId:'chat',messageId:'plan',
  at:123,kind:'blocked',title:'Private goal',message:'Private reason',sessionId:'work',runId:'run',
};

function harness(saved?:Parameters<typeof goalInboxStore>[1]) {
  const clicks:(()=>void)[]=[];
  const close=vi.fn();
  const hooks:InboxPorts={
    notify:vi.fn((_,click)=>{clicks.push(click);return close;}),
    open:vi.fn(),visible:vi.fn(()=>false),changed:vi.fn(),
    save:vi.fn(state=>{saved=structuredClone(state);}),
  };
  const inbox=goalInboxStore(hooks,saved);
  return {inbox,hooks,clicks,close,prefs:()=>saved,list:()=>inbox.handle({type:'list'}).items};
}

describe('Goal notification memory',()=>{
  afterEach(()=>{ vi.useRealTimers(); });
  it('keeps the OS payload private and rehydrates durable preferences without stale destinations',()=>{
    desktop.dir=mkdtempSync(join(tmpdir(),'goals98-'));
    const hooks={visible:()=>false,open:vi.fn(),changed:vi.fn()};
    try {
      const h=createGoalInbox(hooks);
      h.upsert(notice);
      const popup=desktop.shown[0];
      for (const secret of [notice.title,notice.message,notice.dir,notice.sessionId])
        expect(popup.title+popup.body).not.toContain(secret);
      popup.click();
      expect(hooks.open).toHaveBeenCalledWith(notice);
      h.handle({type:'mute',muted:true});
      h.dispose();
      const text=readFileSync(join(desktop.dir,'goal-notifications.json'),'utf8');
      expect(text).not.toContain(notice.message);
      expect(text).not.toContain(notice.dir);
      const r=createGoalInbox(hooks);
      expect(r.handle({type:'list'})).toEqual({muted:true,items:[]});
      r.upsert(notice);
      r.handle({type:'mute',muted:false});
      expect(desktop.shown).toHaveLength(1);
      r.upsert({...notice,sessionId:'work-2'});
      expect(desktop.shown).toHaveLength(2);
      r.remove(notice.id);
      desktop.shown[1].click();
      expect(hooks.open).toHaveBeenCalledTimes(1);
      desktop.supported=false;
      r.upsert(notice);
      expect(r.handle({type:'list'}).items).toEqual([notice]);
      r.dispose();
    } finally {
      desktop.supported=true;
      desktop.shown.length=0;
      rmSync(desktop.dir,{recursive:true,force:true});
    }
  });
  it('deduplicates stable content, keeps one item per goal and routes only current clicks',()=>{
    const {inbox,hooks,clicks,list}=harness();
    inbox.upsert(notice);
    inbox.upsert({...notice,at:900});
    expect(clicks).toHaveLength(1);
    inbox.upsert({...notice,at:500,message:'late reply'});
    expect(clicks).toHaveLength(1);
    const updated={...notice,at:1000,kind:'approval' as const,runId:'new'};
    inbox.upsert(updated);
    const other={...notice,at:2000,id:'two',dir:'/other',projectKey:'another'};
    inbox.upsert(other);
    expect(list()).toEqual([other,updated]);
    clicks[0]();
    expect(hooks.open).not.toHaveBeenCalled();
    clicks[1]();clicks[1]();
    expect(hooks.open).toHaveBeenCalledWith(updated);
    expect(hooks.open).toHaveBeenCalledTimes(1);
    inbox.remove(other.id);
    clicks[2]();
    expect(hooks.open).toHaveBeenCalledTimes(1);
    expect(list()).toEqual([updated]);
    inbox.dispose();
  });
  it('stores no goal text or paths and restores mute and dismissals after the host revalidates',()=>{
    const h=harness();
    h.inbox.upsert(notice);
    h.inbox.handle({type:'dismiss',id:'one'});
    h.inbox.upsert({...notice,at:400});
    h.inbox.handle({type:'mute',muted:true});
    expect(h.list()).toEqual([]);
    const saved=h.prefs();
    for(const secret of [notice.title,notice.message,notice.dir,notice.projectKey,notice.sessionId])
      expect(JSON.stringify(saved)).not.toContain(secret);
    h.inbox.dispose();
    const r=harness(saved);
    expect(r.list()).toEqual([]);
    r.inbox.upsert(notice);
    expect(r.list()).toEqual([]);
    r.inbox.upsert({...notice,kind:'review'});
    expect(r.list()).toHaveLength(1);
    expect(r.clicks).toHaveLength(0);
    r.inbox.handle({type:'mute',muted:false});
    expect(r.clicks).toHaveLength(1);
    r.inbox.dispose();
    r.clicks[0]();
    expect(r.hooks.open).not.toHaveBeenCalled();
  });
  it('snoozes across restart, avoids repeated alerts and cancels resolved reminders',()=>{
    vi.useFakeTimers();
    const h=harness();
    h.inbox.upsert(notice);
    h.inbox.handle({type:'snooze',id:'one'});
    h.clicks[0]();
    expect(h.hooks.open).not.toHaveBeenCalled();
    expect(h.list()).toEqual([notice]);
    vi.advanceTimersByTime(5*60000);
    h.inbox.dispose();
    const r=harness(h.prefs());
    r.inbox.upsert(notice);
    vi.advanceTimersByTime(10*60000-1);
    expect(r.clicks).toHaveLength(0);
    vi.advanceTimersByTime(1);
    r.inbox.upsert(notice);
    expect(r.clicks).toHaveLength(1);
    r.inbox.handle({type:'snooze',id:'one'});
    r.inbox.remove('one');
    vi.advanceTimersByTime(30*60000);
    expect(r.clicks).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('suppresses visible goals and never approves through an alert',()=>{
    const h=harness();
    vi.mocked(h.hooks.visible).mockReturnValue(true);
    h.inbox.upsert(notice);
    expect(h.list()).toEqual([notice]);
    expect(h.clicks).toEqual([]);
    expect(h.hooks.open).not.toHaveBeenCalled();
    const r=harness(h.prefs());
    r.inbox.upsert({...notice,at:888});
    expect(r.clicks).toHaveLength(0);
  });
});

function sample(n:number) {
  const plan:Plan={goal:'demo',summary:'test',tasks:Array.from({length:n},(_,i)=>({
    id:'s'+i,title:'step'+i,type:'backend',instructions:'implement',dependsOn:i?['s'+(i-1)]:[],
  }))};
  const setup:CoordinationSetup={
    projectKey:'p',revision:'r',base:'base',ref:'main',permission:'ask',reasons:{},
    members:[{id:'codex',label:'Codex',fingerprint:'one',engine:'native',resume:'native'},
      {id:'claude',label:'Claude',fingerprint:'two',engine:'native',resume:'native'}],
    sessions:[{id:'existing',member:'codex',title:'previous'}],
    suggested:{tasks:plan.tasks.map(t=>({taskId:t.id,member:'codex',title:t.title,sessionId:'existing'})),
      afterFirst:false,combine:true,callLimit:8,minutes:30,tokenAlert:16000},
  };
  return {plan,setup};
}
describe('Goal authorization',()=>{
  it('does not silently enable a regular plan and restricts continuity to a single cumulative version',()=>{
    const {plan,setup}=sample(2);
    const plain=initialChoice(setup,plan);
    expect(plain.autonomy).toBeUndefined();
    const enabled=enableGoal(plain);
    expect(initialChoice(setup,plan,true)).toEqual(enabled);
    expect(enabled).toMatchObject({autonomy:{mode:'smart',repairs:1,adjustments:1,handoffs:0,backups:[]},
      combine:false,afterFirst:true,tokenAlert:16000,minutes:30,callLimit:8});
    expect(enabled.tasks.map(t=>t.sessionId)).toEqual(['existing',undefined]);
    expect(problem(plan,setup,enabled)).toBeUndefined();
    expect(problem(plan,setup,{...enabled,tasks:plain.tasks})).toBeTruthy();
    expect(problem(plan,setup,{...enabled,combine:true})).toBeTruthy();
    expect(problem(plan,setup,{...enabled,afterFirst:false})).toBeTruthy();
  });
  it('allows eight ordered stages and rejects missing prerequisites, excessive limits and invalid backups',()=>{
    const {plan,setup}=sample(8);
    const choice=initialChoice(setup,plan);
    expect(problem(plan,setup,choice)).toBeUndefined();
    expect(problem(plan,setup,{...choice,tasks:choice.tasks.slice(1)})).toBeTruthy();
    const p=choice.autonomy!;
    for (const invalid of [{repairs:3},{adjustments:-1},{repairs:1.5},{handoffs:2},{handoffs:1},
      {handoffs:1,backups:['claude','claude'] as const}]) {
      expect(problem(plan,setup,{...choice,autonomy:{...p,...invalid,backups:[...(invalid.backups??[])]}})).toBeTruthy();
    }
    p.handoffs=1;p.backups=['claude'];
    expect(problem(plan,setup,choice)).toBeUndefined();
    setup.members[1].blocked='offline';
    expect(problem(plan,setup,choice)).toBeTruthy();
    const nine=sample(9);
    expect(problem(nine.plan,nine.setup,initialChoice(nine.setup,nine.plan))).toBeTruthy();
  });
  it('exposes recovery and resume only when explicitly allowed',()=>{
    const p:GoalProgress={state:'waiting',revision:1,done:[],current:0,repairs:0,handoffs:0,adjustments:0,events:[],reason:''};
    expect(controls(p)).not.toContain('resume');
    expect(controls({...p,canResume:true})).toContain('resume');
    expect(controls({...p,state:'interrupted',canResume:true})).toEqual([]);
    expect(controls({...p,state:'interrupted',canRecover:true})).toEqual(['recover']);
    expect(controls({...p,state:'stopped',canResume:true})).toEqual([]);
  });
});
it('includes English strings and all substitutions used by the goal interfaces',()=>{
  for(const file of ['components/goals/GoalOptions.tsx','components/goals/GoalStatus.tsx','components/goals/policy.ts',
    'components/goals/GoalInbox.tsx','../electron/goalNotifications/index.ts','components/coordination/CoordinationCard.tsx',
    'components/coordination/CoordinationPlan.tsx','components/coordination/CoordinationProgress.tsx',
    'components/coordination/LeadGuidance.tsx','components/coordination/model.ts']){
    for(const [,key] of readFileSync('desktop/src/'+file,'utf8').matchAll(/\btr\("([^"]+)"/g)){
      const text=goals98[key]||english[key];
      expect(text,key).toBeTruthy();
      expect(text.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
});
