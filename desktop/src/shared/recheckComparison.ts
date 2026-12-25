import type { Check } from '../../../src/core/verification.js';

type Row = {
  name: string;
  oldState?: Check['state'];
  newState?: Check['state'];
  changedArgs: boolean;
};

const test = 'npm run test';
const timedTest = 'npm run test -- --testTimeout=60000';
const alternatives = new Map([
  [test, timedTest],
  [timedTest, test],
]);

export function compareRecheck(first: readonly Check[], latest: readonly Check[]) {
  const names = first.map(({ name }) => name);
  const samePlan =
    names.length > 0 &&
    names.length === latest.length &&
    new Set(names).size === names.length &&
    names.every((name, i) => name === latest[i].name);
  const allPassed = latest.length > 0 && latest.every(({ state }) => state === 'passed');

  const remaining = [...latest];
  function take(name: string | undefined) {
    if (name === undefined) return;
    const index = remaining.findIndex((check) => check.name === name);
    if (index >= 0) return remaining.splice(index, 1)[0];
  }

  // Reserve all exact matches before pairing commands with different arguments.
  const exact = names.map(take);
  const rows: Row[] = first.map(({ name, state: oldState }, i) => {
    const match = exact[i] ?? take(alternatives.get(name));
    if (!match) return { name, oldState, changedArgs: false };
    const changedArgs = name !== match.name;
    return {
      name: changedArgs ? `${name} → ${match.name}` : name,
      oldState,
      newState: match.state,
      changedArgs,
    };
  });
  for (const { name, state } of remaining) rows.push({ name, newState: state, changedArgs: false });
  return { samePlan, allPassed, rows };
}
