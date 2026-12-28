import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, FilePlus2, Folder, FolderOpen, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import { tr } from '../../i18n';
import type { EditorListing, EditorWorkspaceProps } from '../../shared/editor';
import { FileIcon, focus, IconButton, row } from './Controls';
import { leaf, mergePage, parent, relativeFile } from './model';

type BrowserProps = Pick<EditorWorkspaceProps,'list'|'onOpen'> & {
  selected?: string;
  create?: (folder:string)=>void;
};
type BranchProps = BrowserProps & {refresh?:boolean;folder?:string; search?:string; depth:number};

function failure(e:unknown) {
  return e instanceof Error && e.message ? e.message : tr("操作失败，请重试。");
}

// Each mounted branch owns its pages. Changing the source, search or folder
// unmounts the old branch, even when its first page has not arrived yet.
function Branch({folder,search,depth,refresh,...props}:BranchProps) {
  const [page,setPage] = useState<EditorListing>({entries:[]});
  const [busy,loading] = useState(true);
  const [error,fail] = useState('');
  const latest=useRef(props.list);
  const epoch=useRef(0);
  const lock=useRef(false);
  const active=useRef<AbortController | undefined>(undefined);
  useLayoutEffect(()=>{latest.current=props.list;});
  async function load(offset=0) {
    if (lock.current) return;
    const token=++epoch.current;
    const request=active.current=new AbortController();
    lock.current=true;
    loading(true);
    fail('');
    try {
      const data=await latest.current({...(folder?{folder}:{}),...(search?{search}:{}),...(offset?{offset}:refresh?{refresh:true}:{})},request.signal);
      if (token===epoch.current) setPage(previous=>mergePage(previous,data,offset));
    } catch(e) {
      if (token===epoch.current) fail(failure(e));
    } finally {
      if (token===epoch.current) {active.current=undefined;lock.current=false; loading(false);}
    }
  }
  useLayoutEffect(()=>{
    const timer=window.setTimeout(()=>void load(),search?70:0);
    return ()=>{clearTimeout(timer);epoch.current++;lock.current=false;active.current?.abort();};
  },[]);
  return <div data-editor-branch="" aria-busy={busy}>
    {page.entries.map(entry=>entry.kind==='folder' ?
      <Directory key={entry.path} {...props} path={entry.path} depth={depth}/> :
      <button key={entry.path} type="button" title={entry.path} data-editor-path={entry.path}
        aria-label={entry.path} aria-current={entry.path===props.selected?'true':undefined}
        style={{paddingLeft:Math.min(depth,6)*12+(search?8:22)}}
        onClick={()=>props.onOpen(entry.path)} className={'w-full flex items-center gap-1.5 py-1.5 pr-1.5 text-left aria-current:bg-active aria-current:text-ink '+row}>
        <FileIcon path={entry.path}/>
        <span className="min-w-0">
          <span className="block truncate">{leaf(entry.path)}</span>
          {search && <span className="block truncate text-[11px] text-ink-muted">{parent(entry.path)||'/'}</span>}
        </span>
      </button>)}
    {busy && <p role="status" className="flex gap-1.5 items-center text-ink-muted p-2">
      <LoaderCircle size={13} className="motion-safe:animate-spin"/>{tr("正在加载…")}</p>}
    {error && <p role="alert" className="px-2 text-err [overflow-wrap:anywhere]">{error}</p>}
    {!busy && !error && !page.entries.length && page.nextOffset==null && !page.truncated &&
      <p className="px-3 py-2 text-ink-muted">{search ? tr("未找到匹配文件") : tr("没有可显示的文件")}</p>}
    {!busy && (error || page.nextOffset!=null) && <button type="button" data-page=""
      onClick={()=>void load(page.nextOffset)} className={'px-3 py-1.5 font-medium '+row}>
      {error ? tr("重试") : tr("加载更多")}</button>}
    {page.truncated && <p className="px-2 py-1.5 text-warn">{tr("只显示了部分结果")}</p>}
  </div>;
}

const Listing = memo(Branch);

function Directory({path,depth,...props}:BrowserProps & {path:string;depth:number}) {
  const [open,toggle]=useState(false);
  const Arrow=open?ChevronDown:ChevronRight;
  const Icon=open?FolderOpen:Folder;
  return <div data-folder="">
    <div className="flex items-center group rounded-md hover:bg-hover">
      <button type="button" data-editor-path={path} title={path} aria-expanded={open}
        onClick={()=>toggle(!open)} style={{paddingLeft:Math.min(depth,6)*12+5}}
        className={'flex flex-1 min-w-0 items-center gap-1 py-1.5 text-left rounded-md cursor-pointer '+focus}>
        <Arrow size={13} className="shrink-0 text-ink-muted"/>
        <Icon size={14} className="shrink-0 text-ink-secondary"/>
        <span className="truncate ml-0.5">{leaf(path)}</span>
      </button>
      {props.create && <IconButton label={tr("在 {0} 中新建文件",path)} onClick={()=>props.create?.(path)}
        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"><FilePlus2 size={13}/></IconButton>}
    </div>
    {open && <Branch {...props} depth={depth+1} folder={path}/>}
  </div>;
}

function navigate(event:KeyboardEvent<HTMLDivElement>) {
  const node=event.target as HTMLElement;
  if (!node.matches('[data-editor-path],[data-page]') || event.nativeEvent.isComposing) return;
  const rows=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-editor-path],[data-page]'));
  const index=rows.indexOf(node as HTMLButtonElement);
  const state=node.getAttribute('aria-expanded');
  const parentFolder=node.closest('[data-editor-branch]')?.closest('[data-folder]');
  let next:HTMLElement|undefined;
  switch(event.key) {
    case 'ArrowUp': next=rows[index-1];break;
    case 'ArrowDown': next=rows[index+1];break;
    case 'Home': next=rows[0];break;
    case 'End': next=rows.at(-1);break;
    case 'ArrowLeft':
      if (state==='true') node.click();
      else next=parentFolder?.querySelector<HTMLButtonElement>('[aria-expanded]')??undefined;
      break;
    case 'ArrowRight':
      if (state==='false') node.click();
      else if (state==='true' && rows[index+1] && node.closest('[data-folder]')?.contains(rows[index+1])) next=rows[index+1];
      break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
}

function NewFile({folder,save,cancel,done}:{
  folder:string; save:EditorWorkspaceProps['onNew'];cancel:()=>void; done:()=>void;
}) {
  const [name,set]=useState(folder?folder+'/':'');
  const [busy,wait]=useState(false);
  const [error,fail]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const live=useRef(false);
  const lock=useRef(false);
  useLayoutEffect(()=>{
    live.current=true;
    input.current?.focus();
    return ()=>{live.current=false;};
  },[]);
  async function submit() {
    if (lock.current) return;
    if (!relativeFile(name)) {
      fail(tr("请输入有效的相对文件路径。"));
      return;
    }
    lock.current=true;wait(true);fail('');
    try {
      await save(name);
      if (live.current) done();
    } catch(e) {
      if (live.current) {fail(failure(e));wait(false);lock.current=false;}
    }
  }
  return <form className="p-2 space-y-1.5 bg-surface [overflow-wrap:anywhere]" aria-busy={busy} onSubmit={e=>{
    e.preventDefault();
    void submit();
  }} onKeyDown={e=>{
    if (e.key==='Escape' && !e.nativeEvent.isComposing) {
      e.preventDefault();e.stopPropagation();
      if (!busy) cancel();
    }
  }}>
    <label className="block font-medium text-ink">{tr("新建文件")}
      <input ref={input} value={name} disabled={busy} placeholder="src/example.ts" spellCheck={false}
        onChange={e=>{set(e.target.value);fail('');}} aria-invalid={!!error}
        className="mt-1.5 w-full rounded-md border border-line-strong bg-canvas px-2 py-1.5 font-mono"/>
    </label>
    <p className="text-ink-muted">{tr("使用已有文件夹，保存时写入磁盘。")}</p>
    {error && <p role="alert" className="text-err">{error}</p>}
    <div className="flex justify-end gap-2">
      <IconButton label={tr("取消新建")} disabled={busy} onClick={cancel}><X size={14}/></IconButton>
      <IconButton label={tr("创建文件标签")} type="submit" disabled={busy||!name.trim()}><Check size={15}/></IconButton>
    </div>
  </form>;
}

export type TreeCommand = {type:'new'|'search'};
export function FileTree({visible,command,list,selected,onOpen,onNew,close}:BrowserProps & {
  visible:boolean; command?:TreeCommand; onNew?:EditorWorkspaceProps['onNew']; close:()=>void;
}) {
  const [query,search]=useState('');
  const [revision,refresh]=useState(0);
  const [folder,create]=useState<string>();
  const input=useRef<HTMLInputElement>(null);
  const results=useRef<HTMLDivElement>(null);
  const tree=useRef<HTMLDivElement>(null);
  const [visited,visit]=useState(false);
  const [composing,compose]=useState(false);
  const needle=query.trim();
  // Cursor updates in CodeMirror should not rerender hundreds of file buttons.
  const callbacks=useRef({list,onOpen});
  useLayoutEffect(()=>{callbacks.current={list,onOpen};});
  const handlers=useMemo<BrowserProps>(()=>({
    list:(q,signal)=>callbacks.current.list(q,signal), onOpen:path=>callbacks.current.onOpen(path),
  }),[]);
  useLayoutEffect(()=>{if (visible) visit(true);},[visible]);
  useLayoutEffect(()=>{
    if (!command) return;
    if (command.type==='new') {
      const existing=tree.current?.parentElement?.querySelector<HTMLInputElement>('form input');
      if (existing) existing.focus();
      else create('');
    } else {input.current?.focus(); input.current?.select();}
  },[command]);
  if (!visible && !visited) return null;
  return <div className="h-full flex flex-col min-w-0 text-ink-secondary" onKeyDown={e=>{
    if (e.key!=='Escape' || e.nativeEvent.isComposing) return;
    e.preventDefault();e.stopPropagation();
    if (folder!==undefined) {
      if (!e.currentTarget.querySelector('form[aria-busy=true]')) {create(undefined);input.current?.focus();}
    }
    else if (query) {search(''); input.current?.focus();}
    else close();
  }}>
    <div className="flex gap-1 items-center px-2 py-1.5">
      <label className="flex-1 min-w-0 flex items-center gap-1.5 px-2 rounded-lg bg-hover focus-within:ring-1 ring-line-strong">
        <Search size={13} className="shrink-0 text-ink-muted"/>
        <input ref={input} type="search" maxLength={1024} onCompositionStart={()=>compose(true)}
          onCompositionEnd={()=>compose(false)} className="w-full min-w-0 h-7 outline-none text-ink" spellCheck={false}
          value={query} placeholder={tr("搜索文件名")} aria-label={tr("搜索文件名")} onChange={e=>search(e.target.value)}
          onKeyDown={e=>{
            if (e.nativeEvent.isComposing) return;
            if (e.key==='ArrowDown' || e.key==='Enter') {
              e.preventDefault();
              const first=(needle?results:tree).current?.querySelector<HTMLButtonElement>('[data-editor-path]');
              if (e.key==='ArrowDown') first?.focus(); else if (needle) first?.click();
            }
          }}/>
      </label>
      <IconButton label={tr("刷新文件树")} onClick={()=>refresh(v=>v+1)}><RefreshCw size={14}/></IconButton>
    </div>
    {onNew && folder!=null && <NewFile key={folder} folder={folder} save={onNew}
      done={()=>{create(undefined);close();}} cancel={()=>{create(undefined);input.current?.focus();}}/>}
    <div ref={tree} key={revision} hidden={!!needle} className="px-1.5 pb-2 flex-1 min-h-0 overflow-y-auto" onKeyDown={navigate}>
      <Listing depth={0} refresh={revision>0} selected={selected} {...handlers} create={onNew && folder==null ? create : undefined}/>
    </div>
    {needle && !composing && <div ref={results} key={JSON.stringify([revision,needle])}
      className="px-1.5 pb-2 flex-1 min-h-0 overflow-y-auto" onKeyDown={navigate}>
      <Listing depth={0} selected={selected} {...handlers} search={needle}/>
    </div>}
  </div>;
}
