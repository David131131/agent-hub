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
  expect(part.text).toContain('export function active(projects) {');
  expect(part.text).not.toContain('diff --git');
  expect(part.text.length).toBeLessThan(source.length);
});

const make = (lines: string[], truncated=false) =>
  compactPatch('src/data.ts',{text:lines.join('\n'),truncated});

it('preserves the whole small enclosing function including deduplication and a loop, without the next function', () => {
  const body = [
    ' function publish(items) {', '   const seen = new Set();', '   const result = [];',
    '   for (const entry of items) {', '     if (seen.has(entry.id)) continue;', '     seen.add(entry.id);',
    '-    result.push(entry);', '+    if (entry.ready) result.push(entry);',
    '   }', '   return result;', ' }',
  ];
  const part=make(['@@ -10,12 +10,12 @@ unrelated', ' const outside = 123;', ...body, ' function sibling() { return 0; }']);
  expect(part.text.split('\n').slice(1)).toEqual(body);
  expect(part.text).not.toMatch(/outside|sibling|unrelated/);
});

it('preserves a compact arrow scope and ignores braces in literals', () => {
  const body = [
    ' const badge = (x) => {', '   const prefix = "}";', '   const open = "{";',
    '-  return open + x;', '+  return prefix + x;', ' };',
  ];
  expect(make(['@@ -1,5 +1,5 @@',...body]).text.split('\n').slice(1)).toEqual(body);
});

it('traces independent bindings one step upstream in a longer fragment', () => {
  const part=make(['@@ -29,8 +29,8 @@',
    ' const source = readCache();', ' const page = unique(source);', ' const at = getTime();',
    ' const tz = getZone();', ' const ignored = 42;', ' if (ok) {',
    '-  consume(page, at);', '+  consume(page, at, tz);', ' }']);
  expect(part.text).toContain('readCache()');
  expect(part.text).toContain('unique(source)');
  expect(part.text).toContain('getTime()');
  expect(part.text).toContain('getZone()');
  expect(part.text).toContain('if (ok)');
  expect(part.text).not.toContain('ignored');
});
