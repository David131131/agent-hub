import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { handoff96 } from '../desktop/src/i18n/handoff96.js';
import { english } from '../desktop/src/i18n/strings.js';
import { reviewIssue } from '../desktop/src/components/workSessions/recovery.js';
import { compactPatch, handoffText, patchMaterials } from '../desktop/src/components/workSessions/handoff.js';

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

it('keeps changes-only independent and ordered, and strips file paths and hunk titles',()=>{
  const text=source.replace('@@ -1,5 +1,5 @@','@@ -1,5 +1,5 @@ title-only').replaceAll('\n','\r\n');
  const compact=compactPatch('src/data.ts',{text,truncated:false},'changes');
  expect(compact.text).toBe('@@ -1,5 +1,5 @@\n-  return newest;\n+  return newest.filter(p => p.active);');
  expect(compact.coverage).toMatchObject({mode:'changes',changed:2,included:2,context:0});
  const full=compactPatch('src/data.ts',{text,truncated:false});
  expect(full.text).not.toMatch(/title-only|src\/projects/);
  expect(full.coverage).toMatchObject({changed:2,included:2,context:4,uncertain:false});
  console.log('Selected diff characters',{original:source.length,changes:compact.text.length,context:full.text.length});
});

it('reserves every changed line before spending on titles or context in earlier hunks',()=>{
  const tail='+'+'x'.repeat(1100);
  const text=source+'\n@@ -30 +30 @@\n-final\n'+tail;
  for (const mode of ['context','changes'] as const) {
    const result=compactPatch('x.ts',{text,truncated:false},mode);
    expect(result.text).toContain('+  return newest.filter(p => p.active);');
    expect(result.text).toContain('-final\n'+tail);
    expect(result.text).not.toContain('const newest');
    expect(result.coverage).toMatchObject({included:4,changed:4,uncertain:true});
    expect(result.text.length).toBeLessThanOrEqual(1200);
  }
  const exact=make(['@@ -0,0 +1 @@','+'+'x'.repeat(1199)]);
  expect(exact.text.length).toBe(1200);
  expect(exact.coverage?.included).toBe(1);
});

it('never slices a changed line, silently joins a cut-off tail, or claims all changes are available',()=>{
  const part=make(['@@ -1 +1 @@','-'+'💡'.repeat(650),'+replacement','+partial'],true);
  expect(part.text).toBe('@@ -1 +1 @@\n+replacement');
  expect(part.coverage).toMatchObject({truncated:true,uncertain:true,changed:2,included:1});
  const round={id:'run',head:'a'.repeat(40),checks:[]} as unknown as WorkRound;
  const draft=handoffText(round,'','',[part]);
  expect(draft).toContain('变动不完整');
  expect(reviewIssue(draft)).toBeUndefined();
  expect(reviewIssue(handoffText(round,'','',[{...part,text:'apiKey = fake'}]))).toBeTruthy();
});

it('keeps a necessary follow-up and conditions but excludes unrelated locals and other hunks',()=>{
  const result=make(['@@ -40,5 +40,5 @@', ' const hidden = 1;', ' if (items.length) {',
    '-  const total = items.length;', '+  const total = count(items);','   return total / 2;', ' }',
    '@@ -70,3 +70,3 @@',' const items = fromAnotherScope();','-if (idle)','+if (idle || busy)','   return;']);
  expect(result.text).toContain('if (items.length)');
  expect(result.text).toContain('return total / 2;');
  expect(result.text).toContain('+if (idle || busy)\n   return;');
  expect(result.text).not.toMatch(/hidden|fromAnotherScope/);
  expect(result.coverage?.uncertain).toBe(true);
});

it('does not assume a missing or unbalanced boundary completes the current scope',()=>{
  const material=make(['@@ -1,4 +1,4 @@', ' function changes(x) {','   const unrelated = 10;',
    '-  return x;', '+  if (x) {',' }']);
  expect(material.coverage?.uncertain).toBe(true);
  expect(material.text).not.toContain('unrelated');
  expect(make(['+fallback']).coverage).toMatchObject({uncertain:true,context:0});
  expect(make(['@@ -1 +1 @@',' only context']).issue).toBeTruthy();
});

it('bounds extra context across many hunks and retains all their edits',()=>{
  const blocks=Array.from({length:20},(_,i)=>
    ['@@ -'+i+',2 +'+i+',2 @@',' const item = cache.readLatest();','-old','+use(item)']);
  const {context,changes}=patchMaterials('src/x.ts',{text:blocks.flat().join('\n'),truncated:false});
  expect(context.coverage).toMatchObject({included:40,changed:40,uncertain:true});
  expect(context.text.length).toBeLessThanOrEqual(1200);
  expect(context.text.length-changes.text.length).toBeLessThanOrEqual(360);
});

it('screens both versions before shortening, including hidden text and suspicious extra files',()=>{
  const variants=[
    source+'\n const password = "example";',source+'\n-/Users/example/private',
    source+'\n'+source,'GIT binary patch\n+data','@@@ -1 -1 +1 @@@\n+ignored',
  ];
  for(const text of variants) {
    const parts=patchMaterials('src/x.ts',{text,truncated:false});
    for(const part of Object.values(parts)) expect(part).toMatchObject({text:'',issue:expect.any(String)});
  }
  expect(compactPatch('.env',{text:source,truncated:false}).text).toBe('');
});

it('localizes the mode switch, coverage and caution text without changing placeholders',()=>{
  for (const file of ['ReviewMode.tsx','patchContext.ts','ReviewMaterials.tsx','CandidateReview.tsx','handoff.ts']) {
    const src=readFileSync('desktop/src/components/workSessions/'+file,'utf8');
    for(const [,str] of src.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const key=JSON.parse(str);
      const translation=handoff96[key] || english[key];
      expect(translation,key).toBeTruthy();
      expect(translation.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
});
