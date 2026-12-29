import { afterEach, expect, it, vi } from 'vitest';
import { FileBook, modified } from '../desktop/src/components/code/book.js';
import { comparison } from '../desktop/src/components/code/compare.js';
import { cleanupRecent, recentFile, rememberFile } from '../desktop/src/components/code/recentFile.js';
import type { EditorCommand, EditorResult } from '../desktop/src/shared/editor.js';

const projectKey = 'a'.repeat(64);
const source = { dir: '/example', projectKey };
const pin = { runId: '20261227-094411-bbbb', head: 'c'.repeat(40) };
const revision = '1'.repeat(64);
const path = 'src/app.ts';
const doc = (path:string,text='original',stamp=revision):EditorResult =>
  ({ok:true, file:{path, text, revision:stamp, eol:'lf', bom:false}});
function setup() {
  const invoke = vi.fn<(cmd: EditorCommand) => Promise<EditorResult>>(async command =>
    'path' in command && command.path ? doc(command.path) : {ok:false,error:'io'});
  const book = new FileBook(source,invoke,vi.fn(),vi.fn());
  const storage = new Map<string,string>();
  const getItem = vi.fn((key:string)=>storage.get(key) ?? null);
  vi.stubGlobal('localStorage',{setItem:(key:string,value:string)=>storage.set(key,value),getItem,
    removeItem:(key:string)=>storage.delete(key)});
  return {book,invoke,storage,getItem};
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it('records only the confirmed relative location, expires it and removes it when the preference is disabled',async()=>{
  const {book,storage,getItem}=setup();
  const tab=(await book.open(path))!;
  book.edit(tab,'never persist the contents here');
  rememberFile(false,projectKey,tab);
  expect(recentFile(false,projectKey)).toBeUndefined();
  expect(getItem).not.toHaveBeenCalled();
  vi.useFakeTimers();
  rememberFile(true,projectKey,tab);
  const stored=JSON.parse([...storage.values()][0]);
  expect(stored).toEqual([{projectKey,path,revision,at:Date.now()}]);
  expect(recentFile(true,'b'.repeat(64))).toBeUndefined();
  expect(recentFile(true,projectKey)).toEqual(stored[0]);
  vi.advanceTimersByTime(7*86400_000);
  expect(recentFile(true,projectKey)).toBeUndefined();
  expect(storage.size).toBe(0);
  rememberFile(true,projectKey,tab);
  cleanupRecent(false);
  expect(storage.size).toBe(0);
});

it('excludes unverified, live, candidate, conflicting and private paths',async()=>{
  const {book,storage}=setup();
  const tab=(await book.open(path))!;
  for(const item of [
    {...tab,path:'.env'}, {...tab,path:'../other'}, {...tab,path:'/Users/me/code'},
    {...tab,path:'credentials.json'}, {...tab,conflict:'missing' as const}, {...tab,disk:undefined},
    {...tab,origin:{candidate:pin}}, {...tab,origin:{live:{sessionId:'w',runId:pin.runId}}},
  ]) rememberFile(true,projectKey,item);
  rememberFile(true,'path-only',tab);
  expect(storage.size).toBe(0);
});

it('does not expose a stale location and prioritizes explicit open over late restore',async()=>{
  const {book,invoke}=setup();
  const forget=vi.fn();
  const options={revision,enabled:()=>true,forget};
  invoke.mockResolvedValueOnce(doc(path,'external','2'.repeat(64)));
  expect(await book.open(path,{},options)).toBeUndefined();
  expect(book.tabs).toEqual([]);
  expect(book.notice).toMatch(/已变化/);
  expect(forget).toHaveBeenCalledOnce();
  let resolve!:(v:EditorResult)=>void;
  invoke.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  const loading=book.open(path,{},options);
  const other=await book.open('README.md');
  resolve(doc(path));
  await loading;
  expect(book.tabs).toEqual([other]);
  expect(book.active).toBe(other);
});

it('abandons an in-flight restore when the user switches off recovery',async()=>{
  const {book}=setup();
  let enabled=true;
  const read=book.open(path,{},{revision,enabled:()=>enabled});
  enabled=false;
  await read;
  expect(book.active).toBeUndefined();
  expect(book.notice).toBe('');
  expect(book.loading).toBe(false);
});

it('preserves dirty project text across explicit source switches without reusing a different candidate',async()=>{
  const {book}=setup();
  const local=(await book.open(path))!;
  book.edit(local,'mine');
  const candidate=await book.open(path,{candidate:pin});
  book.focusSource({...pin,runId:'another'});
  expect(book.active).toBeUndefined();
  book.focusSource(pin);
  expect(book.active).toBe(candidate);
  book.focusSource();
  expect(book.active).toBe(local);
  expect(book.active?.text).toBe('mine');
  expect(book.dirty).toBe(true);
});

it('compares a missing disk file and copies the edit into a new unsaved tab only',async()=>{
  const {book,invoke}=setup();
  const tab=(await book.open(path))!;
  book.edit(tab,'keep my work');
  invoke.mockResolvedValue({ok:false,error:'missing'});
  await book.check(tab);
  const diff=await comparison(book,tab,pin);
  expect(diff.left.text).toBe('keep my work');
  expect(diff.right.label).toContain('无此文件');
  expect(diff.candidate).toBeUndefined();
  await book.create('new.ts',tab);
  expect(book.active?.text).toBe(tab.text);
  expect(modified(book.active!)).toBe(true);
  expect(tab.conflict).toBe('missing');
  expect(book.tabs).toHaveLength(2);
  await book.save(tab);
  expect(invoke.mock.calls.find(([cmd])=>cmd.type==='save')).toBeUndefined();
  invoke.mockResolvedValueOnce(doc('new.ts','keep my work','3'.repeat(64)));
  await book.save(book.active!);
  expect(invoke).toHaveBeenLastCalledWith({type:'save',source,input:{path:'new.ts',text:tab.text,revision:null}});
  expect(tab.conflict).toBe('missing');
  expect(book.dirty).toBe(true);
});

it('refuses a colliding copy and never drops edits typed while checking its path',async()=>{
  const {book,invoke}=setup();
  const tab=(await book.open(path))!;
  book.edit(tab,'keep');
  tab.conflict='conflict';
  await expect(book.create('exists.ts',tab)).rejects.toMatchObject({code:'exists'});
  invoke.mockResolvedValueOnce({ok:false,error:'missing'});
  const copying=book.create('new.ts',tab);
  book.edit(tab,'even more edits');
  await expect(copying).rejects.toMatchObject({code:'stale'});
  expect(book.tabs).toEqual([tab]);
  expect(book.active?.text).toBe('even more edits');
});
