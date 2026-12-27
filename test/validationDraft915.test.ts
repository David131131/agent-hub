import { expect, it } from 'vitest';
import type { WorkState } from '../desktop/src/shared/workSessions.js';
import { validationDraft } from '../desktop/src/components/workSessions/validationDraft.js';

const member = {id:'codex',label:'Codex',engine:'native',fingerprint:'a',resume:'native'} as const;
const observed: WorkState = {
  projectKey:'repo', revision:7, members:[member],
  sessions:[{id:'work',member,title:'demo',updated:1,draft:'old',rounds:[{
    id:'run',taskId:'1',prompt:'implement',phase:'running',activity:[],checks:[],files:[],
    message:'',started:1,live:{stage:'executing',since:1},
    validation:{mode:'smart',scope:'standard',checks:6,repeat:{kind:'test',count:6,result:'passed',level:'wrap'}},
  }]}]
};
const work = observed.sessions[0]!;
const round = work.rounds[0]!;
const append = (state: WorkState, draft='typing') =>
  validationDraft('repo',work,round,state,s=>s.id==='work'?draft:'', 'wrap up');

it('preserves unsaved text in the right work draft and never writes twice', () => {
  const next = append(observed);
  expect(next).toEqual('typing\n\nwrap up');
  expect(work.draft).toBe('old');
  expect(() => append(observed,next)).toThrow();
  expect(() => append(observed,'a'.repeat(15999))).toThrow();
});

it('permits a troubleshooting draft on matching repeated failure evidence, never a wrap-up', () => {
  const state = structuredClone(observed);
  const current=state.sessions[0]!.rounds[0]!;
  const signal=current.validation!.repeat!;
  signal.result='failed';
  signal.level='repeat';
  const append = () => validationDraft('repo', work, current, state, s=>s.draft, 'diagnose');
  expect(append()).toBe('old\n\ndiagnose');
  signal.level='wrap';
  expect(append).toThrow();
});

it('requires the same verified running work round and currently active evidence', () => {
  const stale=structuredClone(round);
  stale.validation!.repeat!.result='failed';
  expect(() => validationDraft('repo', work, stale, observed, s=>s.draft, 'wrap up')).toThrow();
  for (const key of ['project','identity','binding','recipient','session','round','stop','approve','pending','live',
      'moved','mode','handled','observe','failure','repeated','candidate']) {
    const state = structuredClone(observed);
    const session=state.sessions[0]!;
    const r=session.rounds[0]!;
    switch(key) {
      case 'project': state.projectKey='new';break;
      case 'identity': session.member.fingerprint='b';break;
      case 'binding': session.blocked='unavailable';break;
      case 'recipient': state.members=[];break;
      case 'session': session.id='other';break;
      case 'round': session.rounds.push({...r,id:'newer'});break;
      case 'stop': r.phase='stopping';break;
      case 'approve': r.awaitingApproval=true;break;
      case 'pending': r.guidance=[{id:'g',text:'later',at:12,status:'sending'}];break;
      case 'live': delete r.live;break;
      case 'moved': delete r.validation!.repeat;break;
      case 'mode': r.validation!.mode='native';break;
      case 'handled': r.validation!.repeat!.count++;break;
      case 'observe': r.validation!.repeat!.level='observe';break;
      case 'candidate': session.candidateId='new';break;
      case 'repeated': r.validation!.checks+=6;break;
      case 'failure': r.validation!.repeat!.result='failed';break;
    }
    expect(() => append(state),key).toThrow();
  }
});
