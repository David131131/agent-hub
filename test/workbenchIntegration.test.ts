import { describe, expect, it } from 'vitest';
import { pairedReviews } from '../desktop/src/components/inspection/chatResults.js';
import {
  confirmedDelivery,
  filesForVersion,
  sameSession,
  versionName,
  type Inspection,
} from '../desktop/src/components/inspection/model.js';
import type { ChatMessage, Delivery, HistoricalRunDetail } from '../desktop/src/shared/types.js';
import type { Artifact, ArtifactSource } from '../desktop/src/shared/artifacts.js';

const dir = '/demo';
const runId = 'one';
const lead: Inspection = { dir, runId, id: 'main', kind: 'lead', head: 'v1' };
const delivery = { outcome: 'pending', published: false, comparison: { head: 'v1' } } as Delivery;
const report = { role: 'system', delivery, runId, content: '验收报告', id: 'r' } as ChatMessage;
const review = { role: 'review', runId, content: '完整的工作总结', id: 's' } as ChatMessage;
const detail = { meta: { runId, cwd: dir, conversationId: 'main' }, result: { delivery } } as HistoricalRunDetail;
const artifact = (source: ArtifactSource, extra: Partial<Artifact> = {}): Artifact => ({
  id: source,
  source,
  availability: 'available',
  conversationId: 'main',
  runId,
  dir,
  revision: 'valid',
  name: 'home.md',
  type: 'document',
  ...extra,
});
describe('a single delivery summary without altering the chat history', () => {
  it('coalesces only adjacent, uniquely matched messages, even with 3000 rows', () => {
    const messages: ChatMessage[] = Array.from({ length: 3000 }, (_, i) => ({
      ...review,
      role: 'user',
      id: String(i),
      runId: undefined,
    }));
    messages.splice(119, 2, report, review);
    const before = structuredClone(messages);
    expect(pairedReviews(messages, 0, 120).size).toBe(0);
    expect(pairedReviews(messages, 120, 240).size).toBe(0);
    expect(pairedReviews(messages, 10, 130).get('r')).toBe(review);
    expect(pairedReviews(messages, 10, 130, 's').size).toBe(0);
    expect(messages).toEqual(before);
    messages.push({ ...review, id: 'ambiguous' });
    expect(pairedReviews(messages, 10, 130).size).toBe(0);
  });
  it.each([
    { isError: true },
    { runId: 'two' },
    { content: ' ' },
    { role: 'lead' },
    { assistance: {} },
    { delivery },
    { files: [{}] },
  ])('preserves a separate row for %o', (extra) => {
    expect(pairedReviews([report, { ...review, ...extra } as ChatMessage], 0, 2).size).toBe(0);
  });
  it('leaves intervening handoffs visible', () => {
    expect(
      pairedReviews([report, { ...review, id: 'q', role: 'system', runId: undefined }, review], 0, 3).size,
    ).toBe(0);
  });
});
describe('inspect the chosen session and revision', () => {
  it('matches a run without trusting names', () => {
    expect(confirmedDelivery(lead, detail)).toBe(delivery);
    for (const change of [{ id: 'other' }, { dir: '/other' }, { runId: 'other' }, { head: 'other' }])
      expect(confirmedDelivery({ ...lead, ...change }, detail)).toBeUndefined();
    expect(confirmedDelivery(lead, null)).toBeUndefined();
    expect(sameSession(lead, { ...lead, kind: 'work' })).toBe(false);
    expect(sameSession(lead, { ...lead, dir: '/other' })).toBe(false);
    expect(confirmedDelivery({ ...lead, kind: 'work', id: 'session-id' }, detail)).toBe(delivery);
  });
  it('filters by source, actual version, project, conversation and availability', () => {
    const candidate = artifact('candidate');
    const data = {
      delivery,
      warnings: [],
      items: [
        candidate,
        artifact('before'),
        artifact('snapshot'),
        artifact('current'),
        ...(
          [
            { availability: 'changed' },
            { revision: '' },
            { dir: '/other' },
            { runId: 'two' },
            { conversationId: 'another' },
            { change: 'deleted' },
          ] as Partial<Artifact>[]
        ).map((change) => artifact('candidate', change)),
      ],
    };
    expect(filesForVersion(lead, delivery, data)).toEqual([candidate]);
    expect(filesForVersion(lead, delivery, { ...data, conversationId: 'other' })).toBeUndefined();
    expect(
      filesForVersion(lead, delivery, { ...data, delivery: { ...delivery, published: true } }),
    ).toBeUndefined();
    const published = { ...delivery, outcome: 'completed' as const, published: true };
    expect(filesForVersion(lead, published, { ...data, delivery: published })).toEqual([artifact('snapshot')]);
    expect(
      filesForVersion(lead, published, { ...data, delivery: published, items: [artifact('current')] }),
    ).toEqual([]);
    expect(versionName({ ...published, outcome: 'reverted' })).toContain('撤销');
  });
  it('shows the working directory only when explicitly selected', () => {
    const item = artifact('current', { runId: undefined, conversationId: undefined });
    const data = { items: [item, artifact('current'), artifact('snapshot')], warnings: [] };
    expect(filesForVersion({ ...lead, runId: undefined, head: undefined }, undefined, data)).toEqual([item]);
    expect(filesForVersion(lead, undefined, data)).toBeUndefined();
  });
});
