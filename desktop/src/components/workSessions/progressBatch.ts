import type { WorkProgress } from '../../shared/workSessions.js';
import type { PerformanceMode } from '../../shared/scale.js';

function sameRoster(left: WorkProgress, right: WorkProgress) {
  const same = (a: WorkProgress, b: WorkProgress) =>
    a.id === b.id && a.requestId === b.requestId && a.member === b.member && a.title === b.title;
  return (
    same(left, right) &&
    (left.others?.length ?? 0) === (right.others?.length ?? 0) &&
    !left.others?.some((a, i) => !same(a, right.others![i]!))
  );
}

// Only batch the ambient sidebar / pixel labels. Native events, approvals,
// assistance, individual receipts and work history are subscribed separately.
export function progressBatch(emit: (dir: string, progress?: WorkProgress) => void, mode: () => PerformanceMode) {
  const active = new Map<
    string,
    { value: WorkProgress; timer?: ReturnType<typeof setTimeout>; painted: WorkProgress }
  >();
  const next = (dir: string, value?: WorkProgress) => {
    const prior = active.get(dir);
    if (!value || !prior || !sameRoster(value, prior.value)) {
      if (prior) clearTimeout(prior.timer);
      if (value) active.set(dir, { value, painted: value });
      else active.delete(dir);
      emit(dir, value);
      return;
    }
    prior.value = value;
    if (prior.timer !== undefined) return;
    prior.timer = setTimeout(() => {
      prior.timer = undefined;
      const current = prior.value;
      if (
        current.message === prior.painted.message &&
        !current.others?.some((a, i) => a.message !== prior.painted.others![i]!.message)
      )
        return;
      prior.painted = current;
      emit(dir, current);
    }, { auto: 100, economy: 220, performance: 32 }[mode()]);
  };
  return {
    next,
    dispose() {
      for (const entry of active.values()) clearTimeout(entry.timer);
      active.clear();
    },
  };
}
