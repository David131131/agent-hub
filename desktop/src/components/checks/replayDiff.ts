import type { ReplayStep } from '../../shared/checks.js';

const key = (s: ReplayStep) => JSON.stringify([s.kind, s.title, s.device, s.scheme]);

// Reordered checks should compare correctly. Repeated indistinguishable items
// (such as multiple findings from a model) have no reliable correspondence.
export function compareReplay(before: ReplayStep[], after: ReplayStep[]) {
  const pairs: { previous?: ReplayStep; current?: ReplayStep }[] = [];
  const matched = new Set<ReplayStep>();
  for (const previous of before) {
    const same = (s: ReplayStep) => key(s) === key(previous);
    const candidates = after.filter(same);
    const current = candidates.length === 1 && before.filter(same).length === 1 ? candidates[0] : undefined;
    if (current) matched.add(current);
    pairs.push({ previous, current });
  }
  for (const current of after) if (!matched.has(current)) pairs.push({ current });
  return pairs.filter(
    ({ previous, current }) =>
      !previous ||
      !current ||
      previous.state !== current.state ||
      previous.state === 'failed' ||
      previous.state === 'attention',
  );
}
