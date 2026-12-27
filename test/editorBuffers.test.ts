import { expect, it, vi } from 'vitest';
import { FileBook, locked, modified } from '../desktop/src/components/code/book.js';
import { comparison } from '../desktop/src/components/code/compare.js';
import type { EditorCommand, EditorResult } from '../desktop/src/shared/editor.js';

const source = { dir: '/example', projectKey: 'a'.repeat(64) };
const pin = { runId: '20261227-094411-bbbb', head: 'c'.repeat(40) };
const live = { sessionId: 'unshared', runId: pin.runId };
const path = 'src/app.ts';
function doc(text: string, revision = '1', name = path): EditorResult {
  return { ok: true, file: { path: name, revision: revision.repeat(64), text, eol: 'lf', bom: false } };
}
function setup() {
  const invoke = vi.fn<(cmd: EditorCommand) => Promise<EditorResult>>(async () => doc('original'));
  const onDirty = vi.fn(), saved = vi.fn();
  return { book: new FileBook(source, invoke, onDirty, saved), invoke, saved };
}
function defer() {
  let resolve!: (response: EditorResult) => void;
  const promise = new Promise<EditorResult>(done => { resolve = done; });
  return { resolve, promise };
}

it('keeps later edits and the new revision when the first save resolves in another tab', async () => {
  const { book, invoke, saved } = setup();
  const tab = (await book.open(path))!;
  book.edit(tab,'one');
  const wait = defer();
  invoke.mockReturnValueOnce(wait.promise);
  const writing = book.save(tab);
  book.edit(tab,'two');
  await book.save(tab);
  const discard = vi.fn(()=>true);
  book.close(tab.id,discard);
  expect(discard).not.toHaveBeenCalled();
  expect(book.tabs).toEqual([tab]);
  expect(invoke).toHaveBeenCalledTimes(2);
  invoke.mockResolvedValueOnce(doc('readme','1','README.md'));
  const readme = await book.open('README.md');
  wait.resolve(doc('one','2'));
  await writing;
  expect(saved).toHaveBeenCalledOnce();
  expect(tab.disk?.text).toBe('one');
  expect(tab.text).toBe('two');
  expect(book.dirty).toBe(true);
  expect(book.active).toBe(readme);
  expect(book.notice).toBe('');
  invoke.mockResolvedValueOnce(doc('two','3'));
  await book.save(tab);
  expect(invoke).toHaveBeenLastCalledWith({type:'save',source,input:{path,text:'two',revision:'2'.repeat(64)}});
  expect(book.dirty).toBe(false);
});

it('only creates empty files on save and never retries a colliding creation as an overwrite', async () => {
  const { book, invoke } = setup();
  invoke.mockResolvedValueOnce({ok:false,error:'missing'}).mockResolvedValueOnce({ok:true,listing:{entries:[]}});
  await book.create(path);
  const tab = book.active!;
  expect(modified(tab)).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith({type:'list',source,query:{folder:'src'}});
  invoke.mockResolvedValueOnce({ok:false,error:'exists'});
  await book.save(tab);
  expect(invoke).toHaveBeenLastCalledWith({type:'save',source,input:{path,text:'',revision:null}});
  expect(tab.conflict).toBe('exists');
  book.edit(tab,'mine');
  await book.save(tab);
  book.close(tab.id,()=>false);
  await book.reload(tab,()=>false);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(book.active?.text).toBe('mine');
  const split = await comparison(book,tab,pin);
  expect([split.left.text,split.right.text]).toEqual(['mine','original']);
  await book.reload(tab,()=>true);
  expect(book.active).not.toBe(tab);
  expect(book.active?.text).toBe('original');
  expect(book.dirty).toBe(false);
  book.edit(tab,'late');
  expect(book.active?.text).toBe('original');
});

it('ignores old open, check and reload responses when the user changes intent', async () => {
  const { book, invoke } = setup();
  const older = defer();
  invoke.mockReturnValueOnce(older.promise);
  const read = book.open('old.txt');
  const tab = (await book.open(path))!;
  older.resolve(doc('old','1','old.txt'));
  await read;
  expect(book.tabs).toEqual([tab]);
  const check = defer();
  invoke.mockReturnValueOnce(check.promise);
  const checking = book.check(tab);
  book.edit(tab,'newer');
  invoke.mockResolvedValueOnce(doc('newer','2'));
  await book.save(tab);
  check.resolve({ok:false,error:'missing'});
  await checking;
  expect(tab.conflict).toBeUndefined();
  const reload = defer();
  invoke.mockReturnValueOnce(reload.promise);
  const reloading = book.reload(tab,()=>true);
  book.edit(tab,'typed after reload started');
  reload.resolve(doc('disk','3'));
  await reloading;
  expect(book.active?.text).toBe('typed after reload started');
  expect(book.dirty).toBe(true);
});

it('keeps the project, live snapshot and pinned versions of one file separate',async()=>{
  const {book,invoke} = setup();
  const project = (await book.open(path))!;
  book.edit(project,'my draft');
  const a = (await book.open(path,{candidate:pin}))!;
  const b = (await book.open(path,{candidate:{...pin,head:'e'.repeat(40)}}))!;
  const preview = (await book.open(path,{live}))!;
  expect(new Set(book.tabs.map(t=>t.id)).size).toBe(4);
  expect(invoke).toHaveBeenLastCalledWith({type:'activity',source,live,path});
  for (const tab of [a,b,preview]) {
    expect(locked(tab)).toBe(true);
    book.edit(tab,'forbidden');
    await book.save(tab);
    expect(tab.text).toBe('original');
  }
  expect(invoke).toHaveBeenCalledTimes(4);
  invoke.mockResolvedValueOnce(doc('from A'));
  const view = await comparison(book,a,b.origin.candidate);
  expect(invoke).toHaveBeenLastCalledWith({type:'read',source:{...source,candidate:pin},path});
  expect([view.left.text,view.right.text]).toEqual(['my draft','from A']);
  expect(book.dirty).toBe(true);
  expect(book.active).toBe(preview);
});

it.each(['restricted','large','binary','stale','io'] as const)('never treats %s as a deletion', async error=>{
  const {book,invoke} = setup();
  const tab = (await book.open(path))!;
  invoke.mockResolvedValueOnce(doc('left')).mockResolvedValueOnce({ok:false,error});
  await expect(comparison(book,tab,pin)).rejects.toMatchObject({code:error});
});

it('distinguishes an absent side from an existing empty document and rejects a race with typing',async()=>{
  const {book,invoke} = setup();
  const tab = (await book.open(path))!;
  invoke.mockResolvedValueOnce(doc('')).mockResolvedValueOnce({ok:false,error:'missing'});
  const split = await comparison(book,tab,pin);
  expect(split.left).toMatchObject({text:'',absent:false});
  expect(split.right).toMatchObject({text:'',absent:true});
  const loading = comparison(book,tab,pin);
  book.edit(tab,'new');
  await expect(loading).rejects.toMatchObject({code:'conflict'});
});

it('only accepts a matching path and never sends an oversized or unchanged buffer', async()=>{
  const {book,invoke} = setup();
  invoke.mockResolvedValueOnce(doc('other','1','wrong.ts'));
  await book.open(path);
  expect(book.active).toBeUndefined();
  expect(book.error).toBeTruthy();
  const tab = (await book.open(path))!;
  await book.save(tab);
  book.edit(tab,'a'.repeat(1024*1024+1));
  await book.save(tab);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(book.dirty).toBe(true);
  expect(book.error).toBeTruthy();
});

it('limits open tabs without evicting unsaved work and allows choosing an open tab at the limit',async()=>{
  const {book,invoke} = setup();
  invoke.mockImplementation(async cmd=>doc('original','1',cmd.type==='read'?cmd.path:path));
  for(let i=0;i<20;i++) {
    const tab=(await book.open(i+'.ts'))!;
    book.edit(tab,'mine '+i);
  }
  await book.open('overflow.ts');
  expect(book.tabs).toHaveLength(20);
  expect(book.error).toContain('20');
  await book.open('0.ts');
  expect(book.active?.text).toBe('mine 0');
  expect(invoke).toHaveBeenLastCalledWith({type:'read',source,path:'0.ts'});
  expect(invoke).toHaveBeenCalledTimes(21);
});
it('keeps the file name editable when the requested parent is missing', async()=>{
  const {book,invoke}=setup();
  invoke.mockResolvedValue({ok:false,error:'missing'});
  await expect(book.create('absent/sub/file.js')).rejects.toMatchObject({code:'missing'});
  expect(invoke).toHaveBeenLastCalledWith({type:'list',source,query:{folder:'absent/sub'}});
  expect(book.tabs).toHaveLength(0);
  expect(book.dirty).toBe(false);
});

it('never clears a newer conflict with a late background read',async()=>{
  const {book,invoke}=setup();
  const tab=(await book.open(path))!;
  book.edit(tab,'draft');
  const old=defer();
  invoke.mockReturnValueOnce(old.promise);
  const checking=book.check(tab);
  invoke.mockResolvedValueOnce(doc('changed','2'));
  await book.check(tab);
  expect(tab.conflict).toBe('conflict');
  old.resolve(doc('original'));
  await checking;
  expect(tab.conflict).toBe('conflict');
  expect(tab.text).toBe('draft');
  await book.save(tab);
  expect(invoke).toHaveBeenCalledTimes(3);
});
