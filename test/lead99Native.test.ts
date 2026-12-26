import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  checkContinuation,
  rememberNativeTurn,
  type AutonomyBinding,
} from '../desktop/electron/workSessions/autonomy/turn.js';
import type { StoredWork } from '../desktop/electron/workSessions/store.js';
import { workPrompt } from '../desktop/electron/workSessions/workPrompt.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';

function fixture() {
  const grantId = randomUUID();
  const previous: WorkRound = {
    id: '20261220-182144-aaaa',
    taskId: 'work',
    prompt: 'previous secret',
    started: 1,
    ended: 2,
    phase: 'pending',
    message: 'ok',
    activity: [],
    files: ['secret-file'],
    checks: [{ name: 'npm run test', state: 'passed' }],
    from: 'a'.repeat(40),
    head: 'b'.repeat(40),
    continuity: 'new',
    verification: 'passed',
    canReview: true,
  };
  const round: WorkRound = {
    id: '20261220-182144-bbbb',
    taskId: 'work',
    prompt: '阶段任务\n' + '保留约束。'.repeat(500) + '\n验收条件：通过检查。',
    phase: 'confirming',
    started: 3,
    message: '',
    files: [],
    checks: [],
    activity: [],
  };
  const row: StoredWork = {
    projectKey: 'a'.repeat(64),
    candidateKey: 'b'.repeat(64),
    session: {
      id: randomUUID(),
      title: 'test',
      draft: '',
      updated: 3,
      member: {
        id: 'codex',
        label: 'Codex',
        engine: 'native',
        resume: 'native',
        fingerprint: 'c'.repeat(64),
      },
      rounds: [previous],
      candidateId: previous.id,
    },
    checkout: { runId: previous.id, key: 'e'.repeat(64), head: previous.head!, mode: 'auto', nativeId: randomUUID() },
  };
  rememberNativeTurn(row, previous, grantId);
  row.session.rounds.push(round);
  const pin: AutonomyBinding = { kind: 'continue', runId: previous.id, owner: row.session.id, head: previous.head! };
  const check = () => checkContinuation(pin, false, row, round, undefined, grantId);
  return { check, pin, row, previous, round, grantId };
}
type Fixture = ReturnType<typeof fixture>;
const invalid: Record<string, (fixture: Fixture) => void> = {
  'an absent thread': ({ row }) => delete row.checkout!.nativeId,
  'a different well-formed thread': ({ row }) => Object.assign(row.checkout!, { nativeId: randomUUID() }),
  'a reconstructed checkout after restart': ({ row }) => Object.assign(row, { checkout: { ...row.checkout! } }),
  'a different checkout path': ({ row }) => Object.assign(row.checkout!, { runId: '20261220-111111-cccc' }),
  'a different directory identity': ({ row }) => Object.assign(row.checkout!, { key: '1'.repeat(64) }),
  'a permission change': ({ row }) => Object.assign(row.checkout!, { mode: 'full' }),
  'a changed fingerprint': ({ row }) => Object.assign(row.session.member, { fingerprint: '1'.repeat(64) }),
  'a switch to Hub tools': ({ row }) => Object.assign(row.session.member, { engine: 'hub' }),
  'a downgrade to history': ({ row }) => Object.assign(row.session.member, { resume: 'history' }),
  'a new owner': ({ pin }) => Object.assign(pin, { owner: randomUUID() }),
  'a stale candidate': ({ row }) => delete row.session.candidateId,
  'a stale head': ({ pin }) => Object.assign(pin, { head: '0'.repeat(40) }),
  'an intervening failed turn': ({ row, round }) => row.session.rounds.splice(1, 0, { ...round, phase: 'failed' }),
  'an unacknowledged native call': ({ previous }) => Object.assign(previous, { continuity: 'unverified' }),
  'an uncertain steer': ({ previous }) => {
    previous.guidance = [{ id: randomUUID(), status: 'unknown', text: 'x', at: 1 }];
  },
  'a stopped stage': ({ previous }) => Object.assign(previous, { phase: 'stopped' }),
  'a refused check': ({ previous }) => {
    previous.checks = [{ name: 'test', state: 'skipped', detail: '你已拒绝运行这项检查' }];
    previous.verification = 'unverified';
  },
  'a reused check list': ({ round, previous }) => Object.assign(round, { checks: previous.checks }),
  'a reused verdict': ({ round }) => Object.assign(round, { verification: 'passed' }),
  'a reused id': ({ round, previous }) => Object.assign(round, { id: previous.id }),
};
it.each(Object.entries(invalid))('refuses %s before reusing a native stage', (_reason, mutate) => {
  const data = fixture();
  expect(() => data.check().checkCheckout()).not.toThrow();
  mutate(data);
  expect(() => data.check().checkCheckout()).toThrow();
});
it('blocks changed grants, mixed handoffs and late in-place identity swaps', () => {
  const { grantId, pin, row, round, check } = fixture();
  expect(() => checkContinuation(pin, false, row, round, undefined, randomUUID())).toThrow();
  expect(() => checkContinuation(pin, false, row, round, pin, grantId)).toThrow();
  const current = check();
  row.checkout!.nativeId = randomUUID();
  expect(() => current.checkCheckout()).toThrow();
});
it('keeps every new constraint exactly once with no portable fallback or previous context', () => {
  const { round, previous, row, pin } = fixture();
  const id = row.checkout!.nativeId!;
  const native = workPrompt(round, [previous], id, undefined, undefined, true);
  expect(native.prompt.endsWith(round.prompt)).toBe(true);
  expect(native.prompt.split(round.prompt)).toHaveLength(2);
  expect(native.prompt).not.toContain(id);
  expect(native.prompt).not.toMatch(/previous secret|secret-file|npm run test|近期候选摘要/);
  expect(native.prompt).toMatch(/原授权.*隔离目录.*不发布.*不切分支.*不装依赖/);
  expect(native.tag).toMatchObject({
    continuation: 'native',
    contextChars: {
      summary: 0,
      references: 0,
      attachments: 0,
      instructions: native.prompt.length - round.prompt.length - 1,
    },
  });
  expect(native.prompt.length).toBeLessThan(workPrompt(round, [], id).prompt.length);
  expect(() => workPrompt(round, [previous], undefined, undefined, undefined, true)).toThrow();
  expect(() => workPrompt(round, [], id, pin, undefined, true)).toThrow();
});
