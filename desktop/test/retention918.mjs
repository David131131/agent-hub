// Measure the real editor worker's idle release. Use a fresh test profile per policy.
import assert from 'node:assert/strict';
import { location, anchors, uniqueText, sourcePath } from '../../benchmarks/workspace918/fixtures.mjs';

export async function retention({ call, metrics, lag, write, wait, base, param: policy }) {
  const seconds = { economy: 20, auto: 120, performance: 300 }[policy];
  assert(seconds);
  const pref = await call('performanceSettings', { type: 'update', value: { mode: policy, recovery: false } });
  assert.equal(pref.mode, policy);
  const n = 100000,
    dir = location(base, n);
  const projectKey = (await call('projectIndex')).find((p) => p.path === dir)?.projectKey;
  assert(projectKey);
  const source = { dir, projectKey };
  await call('openProject', dir, true, projectKey);
  await wait(1000);
  const storage = async (metric) => {
    const { storage } = await call('performanceSettings', { type: metric === 'cleared' ? 'clearIndex' : 'storage' });
    write({ metric, policy, ...storage, ...metrics() });
    return storage;
  };
  const before = await storage('before');
  assert.equal(before.projects, 0);
  assert.equal(before.volatileBytes, 0);
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    const result = await call('editor', {
      type: 'search',
      source,
      query: { text: uniqueText, matchCase: false, wholeWord: false },
    });
    const value = Math.round(performance.now() - t);
    assert(result.ok);
    const { content } = result;
    assert(!content.truncated);
    const points = new Set(content.matches.map((m) => m.path));
    assert(anchors(n).every((j) => points.has(sourcePath(j))));
    write({ metric: 'content', row: i, n, policy, value, lag: lag(), found: points.size, files: content.files });
  }
  const t = performance.now();
  const active = await storage('active');
  assert.equal(active.projects, 1);
  assert(active.volatileBytes > 0);
  assert(active.volatileBytes <= { economy: 16, auto: 64, performance: 112 }[policy] * 1024 * 1024);
  // Polling the storage control never refreshes the idle timeout.
  await wait((seconds - 5) * 1000);
  assert((await storage('notDue')).volatileBytes > 0);
  await wait(Math.max(0, seconds * 1000 + 2500 - (performance.now() - t)));
  const released = await storage('released');
  assert.equal(released.volatileBytes, 0);
  assert.equal(released.bytes, active.bytes);
  const name = sourcePath(n - 1);
  const start = performance.now();
  const response = await call('editor', { type: 'list', source, query: { search: name.split('/').at(-1) } });
  assert(response.ok && response.listing.entries.some((f) => f.path === name));
  write({ metric: 'reopen', policy, value: Math.round(performance.now() - start), lag: lag() });
  const cleared = await storage('cleared');
  assert.equal(cleared.volatileBytes + cleared.bytes + cleared.drafts, 0);
}
