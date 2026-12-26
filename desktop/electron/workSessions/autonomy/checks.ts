import type { Check } from '../../../../src/core/verification.js';

export function sameChecks(a: Check[], b: Check[]) {
  // The in-memory worker can include optional keys set to undefined.
  return (
    a.length === b.length &&
    a.every((c, i) => {
      const other = b[i];
      return (
        c.name === other.name &&
        c.state === other.state &&
        c.durationMs === other.durationMs &&
        c.detail === other.detail
      );
    })
  );
}

// A smaller set of checks must not silently turn a failure into a pass.
// Keep the original report untouched. A name is not a shell command, and
// a missing command must never be reconstructed or run from an old log.
export function requireFailedChecks(previous: Check[], current: Check[]) {
  const available = new Map<string, number>();
  for (const c of current) available.set(c.name, (available.get(c.name) ?? 0) + 1);
  for (const c of previous) {
    if (c.state !== 'failed') continue;
    const count = available.get(c.name);
    if (!count) {
      current.push({
        name: '原失败项复验',
        state: 'skipped',
        detail: '原失败项不在当前检查计划内，需手动确认检查范围。',
      });
      return;
    }
    available.set(c.name, count - 1);
  }
}
