import { expect, it } from 'vitest';
import { compactPatch } from '../desktop/src/components/workSessions/handoff.js';

const source = [
  'diff --git a/src/projects.ts b/src/projects.ts', '--- a/src/projects.ts', '+++ b/src/projects.ts',
  '@@ -1,5 +1,5 @@', ' export function active(projects) {',
  '   const visible = projects.filter(p => !p.archived);',
  '   const newest = visible.sort((a,b) => b.modified - a.modified);',
  '-  return newest;', '+  return newest.filter(p => p.active);', ' }',
].join('\n');

it('keeps the pre-filter and ordering used by the new return value', () => {
  const part = compactPatch('src/projects.ts', { text:source, truncated:false });
  expect(part.text).toContain('const visible = projects.filter(p => !p.archived);');
  expect(part.text).toContain('const newest = visible.sort((a,b) => b.modified - a.modified);');
  expect(part.text).toContain('-  return newest;\n+  return newest.filter(p => p.active);');
  expect(part.text).not.toContain('export function');
  expect(part.text.length).toBeLessThan(source.length);
});
