import { expect, it } from 'vitest';
import { checkPlanKey } from '../desktop/electron/workSessions/recheck.js';
import { appendRecovery, eligibleForReview, reviewIssue, reviewText, safeReviewFile } from '../desktop/src/components/workSessions/recovery.js';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';

const round: WorkRound = {
  id:'first', taskId:'work', prompt:'other instructions', phase:'pending', message:'private',
  started:1, ended:2, head:'a'.repeat(40), files:['private.md'], canReview:true,
  activity:['activity'], checks:[{name:'test-private', state:'failed', detail:'private error'}],
  recheck:{head:'a'.repeat(40), at:3, checks:[{name:'private',state:'passed'}]},
};

it('never attaches unselected files, check commands or messages to a review', () => {
  const text = reviewText(round,'look here', 'selected line');
  for (const s of [round.head!, 'first', 'look here', 'selected line', '0/1', '1/1']) expect(text).toContain(s);
  for (const s of ['private', 'other instructions', 'activity']) expect(text).not.toContain(s);
  expect(reviewText({...round,recheck:{...round.recheck!,head:'other'}},'','a')).not.toContain('补充复验');
});

it('blocks common sensitive paths, credential markers and excess text', () => {
  expect(safeReviewFile('src/index.tsx')).toBe(true);
  for (const value of ['.env.test','config/.env','x/../file','C:\\secret','/tmp/y','key.pem','x/.git/config','dir\nfile'])
    expect(safeReviewFile(value)).toBe(false);
  for (const value of ['API_KEY = "example-only"', 'Authorization: Bearer example','/Users/example/foo','a'.repeat(8001)])
    expect(reviewIssue(value)).toBeTruthy();
  expect(reviewIssue('normal code')).toBeUndefined();
});

it('refuses replaced heads, outdated reports and already processed candidates', () => {
  const session = {rounds:[round],candidateId:round.id} as WorkSession;
  expect(eligibleForReview(session,round)).toBe(true);
  for (const edit of [{head:'other'},{recheck:undefined},{canReview:false},{phase:'published' as const}])
    expect(eligibleForReview({...session, rounds:[{...round,...edit}]},round)).toBeFalsy();
});

it('appends without silently erasing, clipping or repeating existing text', () => {
  expect(appendRecovery('my draft','old')).toBe('my draft\n\nold');
  expect(appendRecovery('my draft\n\nold','old')).toBeUndefined();
  expect(appendRecovery('a'.repeat(16000),'more')).toBeUndefined();
  expect(appendRecovery('', 'keep me')).toBe('keep me');
});

it('binds the exact arguments, timeout, version and file scope, even for identical command labels', () => {
  const command = {name:'test',argv:['node','one']};
  const plan = checkPlanKey('rev',['one'],[command],60);
  expect(checkPlanKey('rev',['one'],[{name:'test',argv:['node','two']}],60)).not.toBe(plan);
  expect(checkPlanKey('rev',['one'],[command],70)).not.toBe(plan);
  expect(checkPlanKey('rev',['two'],[command],60)).not.toBe(plan);
  expect(checkPlanKey('other',['one'],[command],60)).not.toBe(plan);
});
