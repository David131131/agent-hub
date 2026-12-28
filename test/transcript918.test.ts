import { expect, it } from 'vitest';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import { TranscriptRelay, sameSnapshot, restoreChange } from '../desktop/src/shared/transcript.js';
import type { WorkspaceState, WorkspaceUpdate } from '../desktop/src/shared/types.js';

const workspace = (): WorkspaceState => ({
  ...emptyWorkspace('/repo'),
  messages: Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    role: 'user',
    timestamp: '2026-01-01T00:00:00Z',
    content: 'abc'.repeat(24),
  })),
});
const update = (s: WorkspaceState, reason: WorkspaceUpdate['reason'] = 'change'): WorkspaceUpdate => ({
  state: s,
  reason,
});
function tail() {
  const relay = new TranscriptRelay();
  const first = workspace();
  expect(relay.next(update(first)).kind).toEqual('workspace');
  const next = { ...first, revision: 1, messages: [...first.messages, { ...first.messages[0]!, id: 'new' }] };
  const packet = relay.next(update(next, 'assistance'));
  if (packet.kind !== 'transcript') throw Error('expected delta');
  return { first, delta: packet.value, next, relay };
}
it('transmits just the appended message with the original event reason', () => {
  const { first, delta, next, relay } = tail();
  expect(delta.tail.map((m) => m.id)).toEqual(['new']);
  expect(JSON.stringify(delta).length).toBeLessThan(1000);
  const restored = restoreChange(first, delta)!;
  expect(restored.reason).toBe('assistance');
  expect(restored.state.messages).toEqual(next.messages);
  expect(restored.state.messages[0]).toBe(first.messages[0]);
  expect(relay.next(update({ ...next, revision: 2 })).kind).toBe('progress');
  const done = relay.next(update({ ...next, revision: 3 }, 'finished'));
  expect(done.kind).toBe('transcript');
  if (done.kind === 'transcript') expect(done.value.reason).toBe('finished');
});
it('checks the entire stable prefix and resends earlier changes', () => {
  const { relay, next } = tail();
  const changed = next.messages.map((item, i) => (i === 9980 ? { ...item, content: 'modified' } : item));
  const later = relay.next(update({ ...next, revision: 2, messages: changed }));
  if (later.kind !== 'transcript') throw Error('delta');
  expect(later.value.keep).toBe(9980);
  expect(restoreChange(next, later.value)?.state.messages[9980]?.content).toBe('modified');
  const early = changed.map((m, i) => (i === 18 ? { ...m, content: 'replace early message' } : m));
  expect(relay.next(update({ ...next, revision: 3, messages: early })).kind).toBe('workspace');
});
it('rejects mismatches, missing bases, wrong revisions and reordered inputs', () => {
  const { first, delta } = tail();
  for (const known of [
    undefined,
    { ...first, revision: 1 },
    { ...first, path: 'other' },
    { ...first, conversationId: 'another' },
  ]) {
    expect(restoreChange(known, delta)).toBeUndefined();
  }
  for (const invalid of [
    { count: 1 },
    { anchor: 'wrong' },
    { keep: NaN },
    { keep: 0 },
    { previous: -1 },
    { state: { ...delta.state, revision: 4 } },
  ]) {
    expect(restoreChange(first, { ...delta, ...invalid })).toBeUndefined();
  }
});
it('forces a snapshot after reload, context switch, skipped revisions or eviction', () => {
  const { next, relay } = tail();
  relay.clear();
  expect(relay.next(update({ ...next, revision: 2 })).kind).toBe('workspace');
  expect(relay.next(update({ ...next, revision: 4 })).kind).toBe('workspace');
  expect(relay.next(update({ ...next, revision: 5, conversationId: 'another' })).kind).toBe('workspace');
  for (let i = 0; i < 65; i++) relay.next(update({ ...next, path: 'workspace' + i }));
  expect(relay.next(update({ ...next, revision: 6, conversationId: 'another' })).kind).toBe('workspace');
});
it('elides an open snapshot only for the exact project identity, conversation and revision', () => {
  const state = workspace();
  const { revision, conversationId } = state;
  const ticket = { projectKey: 'key', revision, conversationId };
  expect(sameSnapshot(ticket, 'key', state)).toBe(true);
  for (const invalid of [
    undefined,
    { ...ticket, revision: 1 },
    { ...ticket, projectKey: 'old' },
    { ...ticket, conversationId: 'old' },
  ]) {
    expect(sameSnapshot(invalid, 'key', state)).toBe(false);
  }
});
