import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseStatic } from '../src/core/verification914/parse.js';
import { SiteCache, staticSite } from '../src/core/verification914/site.js';
import { verificationFeedback } from '../src/core/verification914/feedback.js';
import { assessRound } from '../desktop/electron/workSessions/autonomy/failure.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';

let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'player-validation-'))});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
const html=(source:string)=>parseStatic('index.html','html',source);
it.each(['search','&#x73;earch','&#115;earch'])('finds a search icon and input ID collision for %s',id=>{
  expect(html('<svg><symbol id="search"></symbol></svg>\n<label>\n<input ID='+id+'></label>').failures)
    .toEqual(['HTML 重复 ID · 1 / 3']);
});
it('does not count comments, strings, templates, mixed case IDs or examples in script as live elements',()=>{
  expect(html([
    '<!-- <div id=foo> -->','<div title="<div id=foo>" id=Foo>',
    '<script>document.write("<p id=foo>")</script>', '<textarea><i id=foo></textarea>',
    '<template><div id=foo><template><b id=foo></template></template>',
    '<style>.foo{content:"<i id=foo>"}</style>','<noscript><div id=foo></noscript>',
    '<iframe><div id=foo></iframe>', '<input id=foo>',
  ].join('\n')).failures).toEqual([]);
});
it('reports only locations, permits targeted repair and never reuses a stale success',()=>{
  const cache=new SiteCache(), page=join(dir,'index.html');
  const a='<input id="privateID">',b='<div id="privateID"></div>';
  writeFileSync(page,a);
  expect(staticSite(dir,['index.html'],cache)?.state).toBe('passed');
  writeFileSync(page,a+'\n'+b);
  const failed=staticSite(dir,['index.html'],cache)!;
  expect(failed.state).toBe('failed');
  expect(verificationFeedback([failed])).toContain('index.html HTML 重复 ID 1 / 2');
  expect(failed.detail).not.toContain('privateID');
  function assess() {
    return assessRound({phase:'pending',ended:1,verification:'failed',checks:[staticSite(dir,['index.html'],cache)],
      head:'a'.repeat(40),from:'b'.repeat(40)} as WorkRound);
  }
  const original=assess();
  expect(original.kind).toBe('repair');
  writeFileSync(page,'\n'+a+'\n'+b);
  expect(assess().signature).toBe(original.signature);
  writeFileSync(page,a+'\n<div id="other"></div>');
  expect(staticSite(dir,['index.html'],cache)?.state).toBe('passed');
});
it('resolves SVG images, linked symbols and objects from local files without opening external resources',()=>{
  const page=join(dir,'index.html');
  writeFileSync(page,'<object data="notes.pdf"></object><svg><image xlink:href="art.webp"/><use href="icons.svg#search"/><use href="#foo"/></svg>');
  const check=staticSite(dir,['index.html']);
  expect(check?.state).toBe('failed');
  for(const file of ['icons.svg','art.webp','notes.pdf']) expect(check?.detail).toContain('缺少资源 '+file);
  expect(check?.detail).not.toContain('#foo');
});
