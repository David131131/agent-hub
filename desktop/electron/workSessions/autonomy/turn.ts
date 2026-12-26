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
  return (source: RepairSource) => {
    if (pin && (source.runId !== pin.runId || source.head !== pin.head || !source.candidateKey)) throw changed();
  };
}
