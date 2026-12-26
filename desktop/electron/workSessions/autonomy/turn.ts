import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewRecord } from '../../../../src/core/review.js';
import { checkStatus, type Check } from '../../../../src/core/verification.js';
import { sameChecks } from './checks.js';
import type { RepairSource } from '../../../../src/core/desktopRepair.js';
import type { WorkRound } from '../../../src/shared/workSessions.js';
import type { StoredWork } from '../store.js';
import type { Handoff } from '../workPrompt.js';
import { assessRound } from './failure.js';

// Private main-process pin, never derived from renderer data or CLI output.
export interface AutonomyBinding {
  kind: 'repair' | 'handoff' | 'stage';
  owner: string;
  runId: string;
  head: string;
}

export function checkContinuation(
  pin: AutonomyBinding | undefined,
  requireNativeResume: boolean,
  row: StoredWork,
  round: WorkRound,
  seed?: Handoff,
) {
  const session = row.session;
  const changed = () => Error('持续任务的来源或成员已改变，请重新核对候选。');
  if (pin) {
    if (session.rounds.at(-1) !== round || (session.forkedFrom && !session.candidateId)) throw changed();
    if (pin.kind === 'repair') {
      const previous = session.rounds.at(-2);
      if (
        pin.owner !== session.id ||
        seed ||
        !previous ||
        previous.id !== pin.runId ||
        session.candidateId !== pin.runId ||
        previous.head !== pin.head ||
        assessRound(previous).kind !== 'repair'
      )
        throw changed();
    } else {
      if (
        !['handoff', 'stage'].includes(pin.kind) ||
        pin.owner === session.id ||
        !seed ||
        seed.owner !== pin.owner ||
        seed.head !== pin.head ||
        seed.runId !== pin.runId ||
        session.rounds.length !== 1 ||
        session.candidateId ||
        row.checkout ||
        row.candidateKey ||
        session.forkedFrom
      )
        throw changed();
    }
  }
  const native = requireNativeResume || (pin?.kind === 'repair' && session.member.engine === 'native');
  if (
    native &&
    (seed ||
      !session.candidateId ||
      session.member.resume !== 'native' ||
      !row.checkout?.nativeId ||
      row.checkout.head !== session.rounds.at(-2)?.head ||
      !['verified', 'new'].includes(session.rounds.at(-2)?.continuity ?? ''))
  )
    throw Error('未能确认原生会话，已停止本轮修复，没有另开线程。');
  const checkout = row.checkout;
  const resumeId = checkout?.nativeId;
  let checks: Check[] | undefined = pin?.kind === 'repair' ? structuredClone(session.rounds.at(-2)!.checks) : undefined;
  return {
    checkCheckout() {
      // The meter intentionally clears the durable ID on dispatch. Check the
      // authorization just before taking the local ID and again at reservation.
      if (native && (!checkout || checkout !== row.checkout || checkout.nativeId !== resumeId)) throw changed();
    },
    checkSource(source: RepairSource) {
      if (!pin) return;
      if (source.runId !== pin.runId || source.head !== pin.head || !source.candidateKey) throw changed();
      const { run, d, range, identity } = reviewRecord(pin.runId);
      const plan = JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8'));
      if (
        identity !== source.key ||
        plan.workSessionId !== pin.owner ||
        plan.workCandidateKey !== source.candidateKey ||
        d.outcome !== 'pending' ||
        d.published ||
        range.head !== source.head ||
        range.base !== source.base ||
        run.ref !== source.ref ||
        checkStatus(d.verification.checks) !== d.verification.status ||
        (pin.kind === 'stage' && d.verification.status === 'failed') ||
        (pin.kind === 'repair' && d.verification.status !== 'failed') ||
        (checks && !sameChecks(checks, d.verification.checks))
      )
        throw changed();
      checks ??= d.verification.checks;
    },
    get previousChecks() {
      return checks;
    },
  };
}
