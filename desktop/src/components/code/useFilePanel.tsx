import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HubClient } from '../../shared/client';
import type { Delivery, ProjectEntry } from '../../shared/types';
import { tr } from '../../i18n';
import { BufferRecovery } from './bufferRecovery';
import { watchMode, workspacePreferences } from '../../workspaceMode';
import { cleanupRecent } from './recentFile';
import { type Candidate, FileBook } from './book';

const Workspace = lazy(() => import('./Workspace'));
export interface OpenFileRequest {
  projectFiles?: boolean;
  candidate?: Candidate;
  path?: string;
  compare?: boolean;
  deleted?: boolean;
  search?: boolean;
  tool?: 'find'|'terminal';
}
export type FileControls = {
  open: (request?: OpenFileRequest) => void;
  hide: () => void;
  visible: boolean;
  dirty: boolean;
};
type Request = OpenFileRequest & { book:FileBook; nonce:number };
type Settings = {
  client: HubClient;
  project: ProjectEntry | null;
  chat: boolean;
  inspecting: boolean;
  closeInspector: () => void;
  saved: () => void;
  leadDraft: (text:string) => void;
  leadId: string;
  delivery?: Delivery;
  runId?: string | null;
};

// This owner lives above the chat key. Hiding the pane, changing recipients
// or switching projects must not tear down an unsaved editor buffer.
export function useFilePanel(props: Settings) {
  const {client,project,chat,inspecting,closeInspector} = props;
  const books = useRef(new Map<string,FileBook>());
  useEffect(()=>{
    // The first preferences read can finish after mount. An unset preference
    // must never cause an opt-in location to be loaded or removed prematurely.
    let enabled=workspacePreferences().recovery;
    if (enabled) cleanupRecent(true);
    return watchMode(()=>{
      const next=workspacePreferences().recovery;
      if (enabled!==next) cleanupRecent(next);
      enabled=next;
      for(const book of books.current.values())book.recovery?.sync(book.tabs);
    });
  },[]);
  const callbacks = useRef(props);
  useLayoutEffect(() => { callbacks.current = props; });
  const dirty = useRef(false);
  const [,refresh] = useState(0);
  const nonce = useRef(0);
  const [request,set] = useState<Request>();
  const key = project?.projectKey;
  const dir = project?.path;
  const available = !!key && !!dir && !!client.editor && chat;
  const hide = useCallback(()=> set(undefined),[]);
  const open = useCallback((options:OpenFileRequest = {}) => {
    if (!available || !dir || !key || !client.editor ||
        key !== callbacks.current.project?.projectKey || dir !== callbacks.current.project?.path) return;
    closeInspector();
    let book = books.current.get(key);
    if (!book) {
      let wasDirty = false;
      const created: FileBook = new FileBook({dir,projectKey:key},client.editor,() => {
        if (created.dirty === wasDirty) return;
        wasDirty = created.dirty;
        const changed = [...books.current.values()].some(value=>value.dirty);
        if (changed !== dirty.current) {
          dirty.current = changed;
          void client.editorDirty?.(changed).catch(()=>{});
        }
        refresh(n=>n+1);
      },() => {
        if (callbacks.current.project?.projectKey === key) callbacks.current.saved();
      });
      if(client.editorRecovery)created.recovery=new BufferRecovery(created.source,client.editorRecovery,()=>refresh(n=>n+1));
      book = created;
      books.current.set(key,book);
    }
    // LRU eviction is restricted to clean, inactive books.
    books.current.delete(key);
    books.current.set(key,book);
    for (const [old,previous] of books.current) {
      if (books.current.size <= 6) break;
      if (old !== key && !previous.dirty) books.current.delete(old);
    }
    set({...options,book,nonce:++nonce.current});
  },[available,dir,key,client,closeInspector]);
  useLayoutEffect(()=>{
    if (request && (!available || inspecting || request.book.source.projectKey !== key)) hide();
  },[available,inspecting,request,key,hide]);
  useEffect(() => {
    const veto = (event:BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = false;
    };
    const shortcut = (e: KeyboardEvent) => {
      if (!available || e.defaultPrevented || e.isComposing || e.repeat || !(e.ctrlKey || e.metaKey) ||
          e.altKey || document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')) return;
      if(e.target instanceof Element && e.target.closest('[data-ade-terminal]') && e.code!=='Backquote')return;
      const key=e.key.toLowerCase();
      if(e.shiftKey && key==='f'){
        // CodeMirror also accepts Shift-Mod-F as single-file find.
        // Route this chord before its keymap, leaving Mod-F untouched.
        e.preventDefault();e.stopPropagation();open({tool:'find'});
      }
      else if(!e.shiftKey && e.code==='Backquote'){e.preventDefault();open({tool:'terminal'});}
      else if(!e.shiftKey && key==='p'){e.preventDefault();open({search:true});}
    };
    window.addEventListener('beforeunload',veto);
    window.addEventListener('keydown',shortcut,true);
    return () => {
      window.removeEventListener('beforeunload',veto);
      window.removeEventListener('keydown',shortcut,true);
    };
  },[available,open]);
  const active = available && !inspecting && request?.book.source.projectKey === key ? request : undefined;
  const controls: FileControls | undefined = available
    ? {open,hide:()=>{
        if (!active?.book.toolsRunning || window.confirm(tr("关闭工作区会停止其中的终端和试运行。继续关闭？")))hide();
      },visible:!!active,dirty:!!books.current.get(key!)?.dirty} : undefined;
  return {
    controls,
    dirty: dirty.current,
    hasChanges: (path:string) => [...books.current.values()].some(b=>b.source.dir === path && b.dirty),
    pane: active && project && <Suspense fallback={
      <div role="status" className="text-xs p-4 text-ink-muted">{tr("正在打开编辑器…")}</div>
    }>
      <Workspace key={key} book={active.book} request={active} projectName={project.name} hide={hide}
        client={client} leadDraft={props.leadDraft} leadId={props.leadId}
        leadCandidate={props.runId && props.delivery?.outcome === 'pending' && props.delivery.comparison?.head
          ? {runId:props.runId,head:props.delivery.comparison.head} : undefined} />
    </Suspense>,
  };
}
