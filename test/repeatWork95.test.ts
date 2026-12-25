import { expect, it } from 'vitest';
import { repeatWork } from '../desktop/src/components/workSessions/repeatWork.js';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';

const round: WorkRound = {
  id:'candidate',taskId:'work',prompt:'Keep existing filters',calls:1,started:2,ended:4,head:'first',
  files:['index.ts'],phase:'pending',activity:[],message:'ready',checks:[{name:'test',state:'failed'}],
};
function session(...rounds: WorkRound[]): WorkSession {
  return {id:'one',title:'filters',draft:'',member:{id:'codex',engine:'native',label:'Codex',resume:'native',fingerprint:'a'},
    updated:4,candidateId:round.id,rounds};
}

it('matches only recent same-session requests, with no mutation, extra dispatch or draft replacement', () => {
  const row = session(round);
  const before = structuredClone(row);
  expect(repeatWork(row, '  '+round.prompt+'\n')?.kind).toBe('task');
  expect(repeatWork(row, 'filters')).toBeUndefined();
  expect(repeatWork(row, round.prompt+' but also sort')).toBeUndefined();
  expect(repeatWork(row, round.prompt,true)).toBeUndefined();
  expect(repeatWork(session({...round,calls:0}), round.prompt)).toBeUndefined();
  const subsequent = Array.from({length:4},(_,i)=>({...round,id:String(i),prompt:'other'}));
  expect(repeatWork(session(round,...subsequent), round.prompt)).toBeUndefined();
  expect(row).toEqual(before);
});

it('flags two completed attempts without a new version but never infers progress from the same file list', () => {
  const failed: WorkRound = {...round,phase:'failed',head:undefined};
  const retry = {...failed,id:'retry'};
  expect(repeatWork(session(failed,retry),'')?.kind).toBe('progress');
  expect(repeatWork(session(failed,retry),retry.prompt)?.kind).toBe('task');
  expect(repeatWork(session({...round,from:round.head},retry),'')?.kind).toBe('progress');
  expect(repeatWork(session(round,retry),'')).toBeUndefined();
  expect(repeatWork(session(failed,{...retry,calls:0}),'')).toBeUndefined();
  for (const phase of ['waiting','running','checking','confirming','stopping','published','discarded','reverted'] as const)
    expect(repeatWork(session(failed,{...retry,phase}),round.prompt)).toBeUndefined();
});

it('only reminds for the current rechecked version and suppresses unrelated or skipped evidence', () => {
  const recheck = {head:round.head!,at:6,checks:round.checks};
  const state = session({...round,recheck});
  expect(repeatWork(state,'')?.kind).toBe('checks');
  expect(repeatWork(state,'new request')).toBeUndefined();
  expect(repeatWork({...state,candidateId:'other'},'')).toBeUndefined();
  expect(repeatWork(session({...round,recheck:{...recheck,head:'other'}}),'')).toBeUndefined();
  expect(repeatWork(session({...round,recheck:{...recheck,checks:[{name:'test',state:'skipped'}]}}),'')).toBeUndefined();
  const validation = {...round,revalidatedFrom:'before',calls:0};
  expect(repeatWork(session({...round,id:'before'},validation),'')?.kind).toBe('checks');
  expect(repeatWork(session({...round,id:'before',head:'older'},validation),'')).toBeUndefined();
});
