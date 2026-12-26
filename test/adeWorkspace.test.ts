import { attentionRows } from '../desktop/src/components/consultations/followUps.js';
import { pinnedFirst, togglePin } from '../desktop/src/shared/pins.js';
import { describe, expect, it } from 'vitest';
import type { WorkRound, WorkSession, WorkState } from '../desktop/src/shared/workSessions.js';
import type { WorkspaceState } from '../desktop/src/shared/types.js';
import type { ConsultationState } from '../desktop/src/shared/consultations.js';
import { directory, ordered, preferences, restore, unread, visit } from '../desktop/src/components/consultations/sessions.js';
import { guidanceProblem, liveRound, steerCommand, supportsLive } from '../desktop/src/components/workSessions/guidance.js';

const round: WorkRound = {
  id: 'active', taskId: 'task', prompt: '本轮工作目标', phase: 'running', message: '正在查看', started: 1,
  activity: [], files: [], checks: [], liveInput: true, canSteer: true,
};
const session: WorkSession = {
  id:'one', member:{id:'codex@left',label:'执行成员',engine:'native',resume:'native',fingerprint:'member-1'},
  title:'项目筛选',draft:'仅修改这里',updated:1,rounds:[round],
};
const state: WorkState = {
  projectKey:'project', revision:1, sessions:[session], members:[{...session.member,liveInput:true}],
};
const steer = (data:WorkState) => steerCommand(data,session,'project',session.draft,'receipt-1');
const lead = { conversationId:'lead', activity:'idle', messages:[] } as unknown as WorkspaceState;
const topics: ConsultationState = {
  projectKey:'project', revision:2, members:[], topics:[{
    id:'one', member:{id:'gemini',name:'咨询成员',engine:'native',images:true,fingerprint:'g',continuation:'native'},
    title:'操作引导',messages:[{id:'reply',role:'assistant',text:'私密消息',at:2}],calls:1,phase:'idle',draft:'',updated:5,
  }],
};
const entries = directory(lead,topics,state);
const baseline = visit(preferences(null),entries,'lead:lead','lead',state.projectKey,true);

describe('project conversation directory', () => {
  it('groups earlier stages only for the same goal and preserves independent or failed reviews', () => {
    const stage = (id:string, index:number, goal?:string): WorkSession => ({
      ...session, id, rounds:[{
        ...round, id, phase:'pending', head:id, canReview:true,
        goalStage: goal ? {id:goal,index} : undefined,
      }],
    });
    const work = {...state, sessions:[stage('first',0,'goal'), stage('last',1,'goal'), stage('other',0,'another'), stage('legacy',0)]};
    const list = () => directory(lead,topics,work);
    const rows = () => attentionRows(list(), baseline, 'lead:lead', lead, topics, work)
      .filter(row => row.entry.page==='work').map(row => row.entry.id).sort();
    expect(list().filter(e=>e.page==='work')).toHaveLength(4);
    expect(list().find(e=>e.id==='first')?.checkpoint).toBe(true);
    expect(rows()).toEqual(['last','legacy','other']);
    work.sessions[0].rounds[0].verification='failed';
    expect(rows()).toContain('first');
    work.sessions[0].rounds[0].verification=undefined;
    work.sessions[1].rounds[0].canReview=false;
    expect(rows()).toContain('first');
  });

  it('keeps pinned chats in manual order across visits, replies and reloads, including legacy favorites', () => {
    const first = preferences(JSON.stringify({...baseline, pinned:['consult:one']}));
    const both = {...first, pinned:togglePin(first.pinned, 'work:one')};
    const next = visit(both, entries, 'consult:one', 'lead', 'project', false);
    const updated = entries.map(e => e.page === 'lead' ? {...e, stamp:'fresh', updated:99} : e);
    const order = ordered(updated, preferences(JSON.stringify(next)), 'consult:one');
    expect(order.map(e=>e.key)).toEqual(['work:one','consult:one','lead:lead']);
    expect(togglePin(next.pinned,'work:one')).toEqual(['consult:one']);
  });

  it('keeps unpinned rows in their underlying order and never trims pins past the visible shortcut limit', () => {
    const rows = Array.from({length:15}, (_,i)=>String(i));
    const pins = rows.slice(4).reverse();
    expect(pinnedFirst(rows, pins, key=>key)).toEqual([...pins,'0','1','2','3']);
    expect(pinnedFirst(rows, [], key=>key)).toEqual(rows);
  });

  it('keeps identical topic and work IDs separate and persists metadata only', () => {
    expect(entries.map(e=>e.key)).toEqual(['lead:lead','consult:one','work:one']);
    expect(JSON.stringify(baseline)).not.toMatch(/私密消息|仅修改这里|本轮工作目标|项目筛选|咨询成员/);
    expect(preferences('{')).toEqual(preferences(null));
  });

  it('restores a valid exact destination but never a replaced project, different Lead or deleted session', () => {
    const next=visit(baseline,entries,'work:one','lead','project',false);
    expect(restore(next,entries,'lead','project')?.page).toBe('work');
    expect(restore(next,entries,'lead','other')).toBeUndefined();
    expect(restore(next,entries,'other','project')).toBeUndefined();
    expect(restore(next,entries.slice(0,2),'lead','project')).toBeUndefined();
    expect(visit(next,entries,'work:one','lead','project',false).recent).toEqual(['work:one','lead:lead']);
  });

  it('ignores typing and distinguishes completion from new unread work and manual favorites', () => {
    const typed=directory(lead,topics,{...state,sessions:[{...session,draft:'明天再处理',updated:15}]});
    expect(typed.some(e=>unread(e,baseline,'lead:lead'))).toBe(false);
    const updated=directory(lead,topics,{...state,sessions:[{...session,rounds:[{...round,phase:'pending'}]}]});
    expect(unread(updated[2]!,baseline,'lead:lead')).toBe(true);
    expect(ordered(updated,{...baseline,pinned:['consult:one']},'lead:lead')[0]?.page).toBe('consult');
    const visited=visit(baseline,updated,'work:one','lead','project',false);
    expect(unread(updated[2]!,visited,'lead:lead')).toBe(false);
  });
});

describe('native in-round guidance', () => {
  it('requires a current compatible member and a running turn with explicit permission', () => {
    expect(supportsLive(state,session)).toBe(true);
    expect(supportsLive({...state,members:[session.member]},session)).toBe(false);
    expect(supportsLive({...state,members:[{...state.members[0]!,engine:'hub'}]},session)).toBe(false);
    for(const phase of ['waiting','confirming','checking','stopping','pending','failed','stopped'] as const)
      expect(liveRound({...round,phase})).toBe(false);
    expect(liveRound({...round,canSteer:false})).toBe(false);
  });

  it('sends text to that exact native round with no run command or attachments', () => {
    expect(steer(state)).toEqual({type:'steer',projectKey:'project',fingerprint:'member-1',
      text:session.draft,id:'one',requestId:'active',guidanceId:'receipt-1'});
    expect(guidanceProblem(round,'   ')).toBeTruthy();
    expect(guidanceProblem(round,'字'.repeat(4000))).toBeUndefined();
    expect(guidanceProblem(round,'字'.repeat(4001))).toBeTruthy();
  });

  it('rejects stale targets, lost capability, a changed draft or project after awaiting persistence', () => {
    for(const value of [
      {...state,projectKey:'new'}, {...state,members:[]}, {...state,members:[{...state.members[0]!,fingerprint:'new'}]},
      ...[{draft:'other'},{candidateId:'changed'},{rounds:[{...round,id:'other'}]},
        {rounds:[{...round,canSteer:false}]}].map(change=>({...state,sessions:[{...session,...change}]})),
    ]) expect(()=>steer(value)).toThrow();
  });

  it('enforces sixteen receipts across the round, including unresolved submissions', () => {
    const guidance = Array.from({length: 16}, (_,i) => ({
      id: String(i), text: '此前补充' + i, status: 'received' as const, at: i,
    }));
    expect(guidanceProblem({...round,guidance},'新内容')).toContain('16 条');
    expect(guidanceProblem({...round,guidance:guidance.slice(1)},'新内容')).toBeUndefined();
  });

  it('does not repeat acknowledged or uncertain guidance, or race a pending request', () => {
    for(const status of ['received','unknown','sending','rejected'] as const) {
      const current={...round,guidance:[{id:'g1',text:'内容',at:2,status}]};
      expect(!!guidanceProblem(current,' 内容 ')).toBe(status!=='rejected');
      expect(!!guidanceProblem(current,'别的内容')).toBe(status==='sending');
    }
  });
});
