import { expect, it } from 'vitest';
import type { Artifact } from '../desktop/src/shared/artifacts.js';
import { highlightFiles, sameArtifact } from '../desktop/src/components/deliverables/highlights.js';

const query = { dir: '/demo', conversationId: 'chat', runId: 'one' };
function item(name: string, props: Partial<Artifact> = {}): Artifact {
  return {
    ...query,
    name,
    id: name,
    source: 'candidate',
    type: 'web',
    revision: 'one',
    availability: 'available',
    ...props,
  };
}
it('prioritizes a verifiable landing page, then visual media, with no source clutter', () => {
  const items = [
    item('contact.html'),
    item('index.html'),
    item('photo.png', { type: 'image' }),
    item('clip.webm', { type: 'video' }),
    item('chart.csv', { type: 'table' }),
    item('index.ts', { type: 'code' }),
  ];
  expect(highlightFiles({ items, warnings: [] }, query, true).map((a) => a.name)).toEqual([
    'index.html',
    'contact.html',
    'photo.png',
    'clip.webm',
    'chart.csv',
  ]);
});
it('never presents the current file, before version, missing snapshot or another chat as the result', () => {
  const items = [
    item('one.html', { source: 'current' }),
    item('two.html', { source: 'before' }),
    item('three.html', { runId: 'two' }),
    item('four.html', { conversationId: 'unrelated' }),
    item('five.html', { dir: '/other' }),
    item('six.html', { change: 'deleted' }),
    item('seven.html', { availability: 'missing' }),
    item('eight.html', { revision: undefined }),
    item('ok.html', { source: 'snapshot' }),
  ];
  expect(highlightFiles({ items, warnings: [] }, query, true)).toEqual([]);
  expect(highlightFiles({ items, warnings: [] }, query, false)).toEqual([items.at(-1)]);
  expect(highlightFiles({ items, warnings: [], conversationId: 'other' }, query, false)).toEqual([]);
});
it('selection follows an exact revision, including its conversation and project', () => {
  const a = item('index.html');
  expect(sameArtifact(a, { ...a })).toBe(true);
  for (const delta of [
    { revision: 'new' },
    { dir: '/copy' },
    { source: 'before' as const },
    { runId: 'two' },
    { conversationId: 'other' },
  ])
    expect(sameArtifact(a, { ...a, ...delta })).toBe(false);
});
