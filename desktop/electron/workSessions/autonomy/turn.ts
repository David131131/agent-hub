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
  kind: 'repair' | 'handoff' | 'stage' | 'continue';
  owner: string;
  runId: string;
  head: string;
}

// Only a receipt produced by this live grant can authorize an automatic next
// stage. Keep the private ID out of grants, display metadata and delivery logs.
// Reloading a work book requires fresh authorization through the ordinary path.
type Checkout = NonNullable<StoredWork['checkout']>;
const receipts = new WeakMap<
  Checkout,
  {
    grantId: string;
    owner: string;
    fingerprint: string;
    runId: string;
    head: string;
    nativeId: string;
    key: string;
    checkoutRun: string;
    mode: Checkout['mode'];
  }
>();

export function rememberNativeTurn(row: StoredWork, round: WorkRound, grantId?: string) {
  const { checkout, session } = row;
  if (!checkout) return;
  receipts.delete(checkout);
  if (!grantId || !checkout.nativeId || !round.head || (round.continuity !== 'verified' && round.continuity !== 'new'))
    return;
  receipts.set(checkout, {
    grantId,
    owner: session.id,
    fingerprint: session.member.fingerprint,
    runId: round.id,
    head: round.head,
    nativeId: checkout.nativeId,
    key: checkout.key,
    checkoutRun: checkout.runId,
    mode: checkout.mode,
  });
}

export function checkContinuation(
  pin: AutonomyBinding | undefined,
  requireNativeResume: boolean,
  row: StoredWork,
  round: WorkRound,
  seed?: Handoff,
  grantId?: string,
) {
  const { session, checkout } = row;
  const previous = session.rounds.at(-2);
  const continuing = pin?.kind === 'continue';
  const changed = () => Error('持续任务的来源或成员已改变，请重新核对候选。');
  if (pin) {
    if (session.rounds.at(-1) !== round || (session.forkedFrom && !session.candidateId)) throw changed();
    if (pin.kind === 'repair' || continuing) {
      if (
        pin.owner !== session.id ||
        seed ||
        !previous ||
        previous.id !== pin.runId ||
        session.candidateId !== pin.runId ||
        previous.head !== pin.head
      )
        throw changed();
      const { kind } = assessRound(previous);
      // Only the coordinator can issue 'continue' after an explicit decision
      // on an unchecked stage. A refusal or skipped permission stays blocked.
      if (continuing ? kind !== 'passed' && kind !== 'unchecked' : kind !== 'repair') throw changed();
      if (
        continuing &&
        (round.id === previous.id ||
          round.checks.length ||
          round.head ||
          round.verification ||
          round.ended ||
          round.continuity ||
          round.revalidatedFrom ||
          round.checkPlan)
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
  const native = continuing || requireNativeResume || (pin?.kind === 'repair' && session.member.engine === 'native');
  if (
    native &&
    (seed ||
      !session.candidateId ||
      session.member.engine !== 'native' ||
      session.member.resume !== 'native' ||
      !row.checkout?.nativeId ||
      row.checkout.head !== previous?.head ||
      !['verified', 'new'].includes(previous?.continuity ?? ''))
  )
    throw Error('未能确认原生会话，已停止本轮，没有另开线程。');
  const resumeId = checkout?.nativeId;
  const receipt = checkout && receipts.get(checkout);
  let checks: Check[] | undefined =
    continuing || pin?.kind === 'repair' ? structuredClone(previous!.checks) : undefined;

  function checkStage() {
    if (!continuing) return;
    if (
      !checkout ||
      checkout !== row.checkout ||
      !receipt ||
      receipts.get(checkout) !== receipt ||
      receipt.grantId !== grantId ||
      receipt.owner !== session.id ||
      receipt.runId !== pin.runId ||
      receipt.head !== pin.head ||
      receipt.nativeId !== resumeId ||
      receipt.fingerprint !== session.member.fingerprint ||
      receipt.key !== checkout.key ||
      receipt.checkoutRun !== checkout.runId ||
      receipt.mode !== checkout.mode ||
      session.member.engine !== 'native' ||
      session.member.resume !== 'native' ||
      checkout.head !== pin.head ||
      row.session !== session ||
      session.candidateId !== pin.runId ||
      session.rounds.at(-1) !== round ||
      session.rounds.at(-2) !== previous ||
      previous?.id !== pin.runId ||
      previous.head !== pin.head ||
      !sameChecks(checks!, previous.checks)
    )
      throw Error('上一阶段的原生会话、工作目录或验收记录无法核对，已停止续接。');
  }
  checkStage();
  return {
    checkCheckout() {
      // The meter intentionally clears the durable ID on dispatch. Check the
      // authorization just before taking the local ID and again at reservation.
      checkStage();
      if (native && (!checkout || checkout !== row.checkout || checkout.nativeId !== resumeId)) throw changed();
    },
    checkSource(source: RepairSource) {
      if (!pin) return;
      checkStage();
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
        (continuing &&
          (plan.workCheckout?.key !== checkout?.key ||
            plan.workCheckout.runId !== checkout?.runId ||
            plan.desktopRepairSource?.head !== previous?.from ||
            run.results[0]?.agent !== session.member.id ||
            run.results[0]?.mergedRange?.head !== pin.head ||
            run.results[0]?.mergedRange?.base !== previous?.from ||
            d.verification.status !== previous?.verification ||
            !['passed', 'unchecked'].includes(assessRound(previous!).kind))) ||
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
