import { describe, expect, it } from 'vitest';
import type { ConsultationState } from '../desktop/src/shared/consultations.js';
import type { WorkState, WorkSession } from '../desktop/src/shared/workSessions.js';
import type { WorkspaceState } from '../desktop/src/shared/types.js';
import { matchesRoute, previousTasks, type Route } from '../desktop/src/components/workbench/members.js';
import { directory } from '../desktop/src/components/consultations/sessions.js';

const member = {id:'codex@dev',label:'开发',engine:'native',resume:'native',fingerprint:'work'} as const;
const session: WorkSession = {
  id:'first',title:'月报',draft:'保留原有草稿',updated:1,member,rounds:[],
};
const work: WorkState = {
  projectKey:'work-key',revision:1,members:[member],sessions:[
    session,
    {...session,id:'second',title:'月报'},
    {...session,id:'third',member:{...member,id:'codex@review'}},
    {...session,id:'fourth',member:{...member,fingerprint:'previous'}},
  ],
};
const reader = {id:member.id,name:'开发',engine:'native',continuation:'native',fingerprint:'discussion',images:true} as const;
const topics: ConsultationState = {
  projectKey:'topics-key',revision:1,members:[reader],topics:[{
    id:'first',title:'月报',messages:[],draft:'咨询草稿',member:reader,updated:2,phase:'idle',calls:0,
  }],
};
const write: Route = {page:'work',projectKey:work.projectKey,id:member.id,fingerprint:member.fingerprint};
const read: Route = {page:'consult',projectKey:topics.projectKey,id:reader.id,fingerprint:reader.fingerprint};

describe('member-first choices', () => {
  it('preserves IDs across identical titles without routing to another member or configuration', () => {
    expect(previousTasks(write,topics,work).map(row=>row.id)).toEqual(['first','second']);
    expect(previousTasks(read,topics,work).map(row=>row.id)).toEqual(['first']);
    expect(JSON.stringify(previousTasks(write,topics,work))).not.toContain(session.draft);
  });
  it('requires an exact binding for each capability and project independently', () => {
    expect(matchesRoute(read,topics)).toBe(true);
    expect(matchesRoute(write,topics)).toBe(false);
    expect(matchesRoute(write,topics,work)).toBe(true);
    for (const route of [read,write]) {
      expect(matchesRoute({...route,projectKey:'unrelated'},topics,work)).toBe(false);
      expect(matchesRoute({...route,fingerprint:''},topics,work)).toBe(false);
      expect(previousTasks({...route,projectKey:'unrelated'},topics,work)).toEqual([]);
    }
    expect(matchesRoute({...write,page:'consult'},topics,work)).toBe(false);
    expect(matchesRoute({...read,page:'work'},topics,work)).toBe(false);
  });
  it('blocks unavailable members and leaves old sessions in history', () => {
    const current={...work,members:[{...member,blocked:'已关闭'}]};
    expect(matchesRoute(write,topics,current)).toBe(false);
    expect(matchesRoute(read,topics,current)).toBe(true);
    expect(matchesRoute(write,topics,{...work,members:[{...member,fingerprint:'new'}]})).toBe(false);
    expect(previousTasks(write,topics,current)).toHaveLength(2);
  });
  it('distinguishes queuing from actual assistance with the matching run id', () => {
    const state={conversationId:'main',messages:[],activity:'idle',requests:[
      {runId:'run',phase:'waiting',query:{kind:'github'}},
    ]} as unknown as WorkspaceState;
    const queued: WorkSession = {...session,rounds:[{id:'queue',taskId:'t',phase:'waiting',started:1,
      prompt:'月报',message:'等待资源',files:[],activity:[],checks:[]}]};
    const active={...work,sessions:[queued,{...queued,id:'other',rounds:[{...queued.rounds[0],id:'run'}]}]};
    expect(directory(state,topics,active).filter(e=>e.page==='work').map(e=>e.status)).toEqual(['等待中','等你登录']);
  });
});
