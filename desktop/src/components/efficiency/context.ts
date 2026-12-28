import type { WorkRound } from '../../shared/workSessions.js';

function known(n: number | undefined): n is number {
  return n != null && Number.isSafeInteger(n) && n >= 0;
}

// Per-round usage is not context-window occupancy. A resumed turn can itself
// contain many model requests. Do not subtract unclassified cache receipts.
export function measuredContext(round: WorkRound, history?: readonly WorkRound[]) {
  if (!round.ended || round.revalidatedFrom) return;
  const { inputTokens: input, outputTokens: output, includedCacheRead: cache } = round;
  const net =
    known(input) && known(output) && known(cache) && cache <= input && known(input - cache + output)
      ? input - cache + output
      : undefined;
  const index = history?.findIndex((r) => r.id === round.id) ?? -1;
  let verified = 0;
  let growth: number | undefined;
  if (
    history &&
    index >= 0 &&
    history[index].head === round.head &&
    history[index].inputTokens === input &&
    history[index].continuity === round.continuity
  ) {
    const runs = history.slice(0, index + 1).filter((r) => !r.revalidatedFrom);
    for (let i = runs.length - 1; i >= 0; i--) {
      if (!runs[i].ended || runs[i].continuity !== 'verified') break;
      verified++;
    }
    const recent = runs.slice(-3);
    const first = recent[0]?.inputTokens;
    if (
      verified >= 2 &&
      recent.length === 3 &&
      known(first) &&
      first > 0 &&
      known(input) &&
      recent.every((r) => !!r.ended && known(r.inputTokens) && !r.validation?.sleepObserved)
    ) {
      const percent = Math.round(((input - first) * 100) / first);
      if (Number.isSafeInteger(percent)) growth = percent;
    }
  }
  return known(net) || verified > 0 ? { net, verified, growth } : undefined;
}
