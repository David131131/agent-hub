import { it, expect } from 'vitest';
import { compareCycles, stressReport } from '../benchmarks/workspace918/compare.mjs';

function run(intervals) {
  let seconds = 0,
    cumulative = 17,
    requests = 41,
    wall = 0;
  const rows = [{ metric: 'tabs', cumulative, requests }];
  for (const [row, { duration = 60, elapsed = duration, cpu = 6, ipc = 8, power = false }] of intervals.entries()) {
    rows.push({ metric: 'burst', row, events: 120 * (row + 1) });
    if (power) rows.push({ metric: 'suspend' }, { metric: 'resume' });
    seconds += duration;
    wall += elapsed;
    cumulative += cpu;
    requests += ipc;
    rows.push({ metric: 'steady', mode: 'soak', row, seconds, wall, cumulative, requests, rss: 600 + row });
  }
  return stressReport(rows);
}

it('pairs the same active rounds and never makes sleep look like a CPU saving', () => {
  const before = run([{}, { cpu: 30, ipc: 44 }, {}, { cpu: 19 }, {}]);
  const after = run([{ cpu: 3 }, { duration: 340, cpu: 1 }, { power: true }, { elapsed: 100 }, { cpu: 3 }]);
  expect(after.cycles).toBe(5);
  expect(after.ipc).toBe(40);
  expect(compareCycles([before, after])).toMatchObject({
    matched: 2,
    excluded: [2, 3, 4],
    versions: [
      { cpu: 10, ipc: 16 },
      { cpu: 5, ipc: 16 },
    ],
  });
});
it('keeps unmatched rounds and unfinished work out of paired averages', () => {
  const a = run([{}, {}]),
    b = run([{ power: true }]);
  expect(compareCycles([a, b])).toEqual({ cycles: 1, matched: 0, excluded: [1], versions: [{}, {}] });
  expect(a.cycles).toBe(2);
  expect(a.closed).toEqual([]);
});
it('checks progress sequence even when a cycle includes a sleep', () => {
  expect(() =>
    stressReport([{ metric: 'tabs' }, { metric: 'burst', events: 119 }, { metric: 'steady', row: 0, seconds: 300 }]),
  ).toThrow();
});
