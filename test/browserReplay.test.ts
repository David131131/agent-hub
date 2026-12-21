import { expect, it } from 'vitest';
import type { ReplayStep } from '../desktop/src/shared/checks.js';
import { compareReplay } from '../desktop/src/components/checks/replayDiff.js';

const item: ReplayStep = { kind: 'function', title: '计数按钮', device: 'desktop', scheme: 'dark', state: 'failed' };
const fixed: ReplayStep = { ...item, state: 'passed' };

it('compares the original step in the same device and color scheme, even after reordering', () => {
  const unchanged: ReplayStep = { ...fixed, device: 'phone' };
  expect(compareReplay([item, unchanged], [unchanged, fixed])).toEqual([{ previous: item, current: fixed }]);
  expect(compareReplay([item], [item])).toEqual([{ previous: item, current: item }]);
  expect(compareReplay([item], [{ ...item, state: 'skipped' }])[0].current?.state).toBe('skipped');
});
it('never credits a different frame, control or check kind as a repair', () => {
  for (const change of [{ device: 'phone' }, { scheme: 'light' }, { title: '切换标签' }, { kind: 'model' }] as const) {
    const other = { ...fixed, ...change };
    expect(compareReplay([item], [other])).toEqual([{ previous: item, current: undefined }, { current: other }]);
  }
  expect(compareReplay([item], [])).toEqual([{ previous: item, current: undefined }]);
});
it('marks repeated indistinguishable findings as unmatched rather than inferring a fix', () => {
  const previous: ReplayStep = { ...item, kind: 'model', title: '截图复核', state: 'attention' };
  const diff = compareReplay([previous, previous], [{ ...previous, state: 'passed' }]);
  expect(diff.filter((row) => !row.current)).toHaveLength(2);
  expect(diff.filter((row) => !row.previous)).toHaveLength(1);
});
