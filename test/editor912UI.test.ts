import { describe, expect, it } from 'vitest';
import type { EditorEntry, EditorTab } from '../desktop/src/shared/editor.js';
import { leaf, parent, mergePage, relativeFile, nextTab, tabContext } from '../desktop/src/components/editor/model.js';

const tab = (path:string, candidate?: string):EditorTab => ({ id:path+(candidate??''),path,dirty:false,candidate });
const file = (path:string):EditorEntry => ({kind:'file', path});

describe('editor workspace helpers',()=>{
  it('keeps the original relative path, including spaces and Unicode',()=>{
    const path = 'src/项目/Order list.tsx';
    expect(relativeFile(path)).toBe(true);
    expect(parent(path)).toBe('src/项目');
    expect(leaf(path)).toBe('Order list.tsx');
    expect(parent('README.md')).toBe('');
  });
  it.each(['','/root','c:/project','folder\\doc','../test','a/../../b','src//app','src/','a/./b','src/a\nb','a/\0b','  '])(
    'rejects malformed or non-relative new file paths %j', path=>expect(relativeFile(path)).toBe(false));
  it('appends unique pages without discarding server order or a partial scan warning',()=>{
    const previous={entries:[file('a'),file('b')],nextOffset:30,truncated:true};
    const next=mergePage(previous,{entries:[file('b'),file('c')],nextOffset:60},30);
    expect(next).toEqual({entries:['a','b','c'].map(file),nextOffset:60,truncated:true});
    expect(previous.entries).toHaveLength(2);
    expect(mergePage(next,{entries:[]},60).nextOffset).toBeUndefined();
  });
  it('ends a stalled cursor without pretending the listing is complete',()=>{
    expect(mergePage({entries:[]},{entries:[file('a')],nextOffset:17},17))
      .toMatchObject({truncated:true,nextOffset:undefined});
  });
  it('keeps candidate labels and enough parent segments to distinguish identical filenames',()=>{
    const tabs=[tab('client/src/index.ts'),tab('server/src/index.ts'),tab('server/src/index.ts','v3'),tab('index.ts')];
    expect(tabs.map(t=>tabContext(t,tabs))).toEqual(['client/src','server/src','server/src · v3','/']);
    expect(tabContext(tab('README.md'),tabs)).toBeUndefined();
  });
  it('wraps tab focus without treating text keys as navigation',()=>{
    expect(nextTab('ArrowLeft',0,5)).toBe(4);
    expect(nextTab('ArrowRight',4,5)).toBe(0);
    expect(nextTab('Home',4,5)).toBe(0);
    expect(nextTab('End',1,5)).toBe(4);
    expect(nextTab('Enter',2,5)).toBeUndefined();
    expect(nextTab('End',0,0)).toBeUndefined();
  });
});
