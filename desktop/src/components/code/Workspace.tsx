import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Columns2, X } from 'lucide-react';
import { tr } from '../../i18n';
import type { HubClient } from '../../shared/client';
import type { EditorQuery, EditorTab } from '../../shared/editor';
import { useWorkbench } from '../workbench';
import { useSourceQuote } from '../inspection/SourceDraft';
import { sensitiveReviewText } from '../workSessions/recovery';
import { EditorWorkspace } from '../editor';
import { CodeSurface, type Cursor, type SurfaceHandle } from './CodeSurface';
import { detail, FileBook, modified, reason, type BufferTab, type Candidate, type Origin } from './book';
import { comparison, type Comparison, originLabel, version } from './compare';
import { languageName } from './languages';
import type { OpenFileRequest } from './useFilePanel';
import { Dock } from './Dock';
import { FileActivity } from './Activity';

interface Props {
  book:FileBook;
  client:HubClient;
  projectName:string;
  request:OpenFileRequest & {nonce:number};
  leadId:string;
  leadDraft:(text:string)=>void;
  leadCandidate?:Candidate;
  hide:()=>void;
}
function meta(t:BufferTab): EditorTab {
  const candidate = t.origin.live || t.origin.candidate ? originLabel(t) : undefined;
  return {
    id:t.id,path:t.path,candidate,saving:t.saving,dirty:modified(t),unsavedNew:!t.disk,
    readOnly:t.disk?.readOnly ? reason(t.disk.readOnly) : t.origin.live
      ? tr("工作副本快照。重新读取可查看最新内容。") : undefined,
    conflict:t.origin.live && t.conflict === 'stale'
      ? tr("工作副本已结束或已更换。此处保留只读快照。")
      : t.conflict ? reason(t.conflict) : undefined,
  };
}
const approveDiscard = (path:string) => window.confirm(tr("放弃对「{0}」的未保存更改？",path));

export default function Workspace({book,request,projectName,client,hide,leadDraft,leadId,leadCandidate}:Props) {
  useSyncExternalStore(book.subscribe,book.revision);
  const shell = useWorkbench();
  const target = shell?.target?.dir === book.source.dir ? shell.target : null;
  const recipient = target?.id && (target.kind !== 'lead' || target.id === leadId)
    ? (target.kind === 'lead' ? tr("负责人") : target.recipient) : undefined;
  const quote = useSourceQuote(target ?? {dir:book.source.dir,id:'',kind:'lead'},leadDraft,()=>{});
  const identity = JSON.stringify([target?.kind,target?.id]);
  const [pinned,override] = useState<{scope:string;pin:Candidate}>();
  const fromWork = target?.kind === 'work' && target.runId && target.runId === target.candidateId && target.head
    ? {runId:target.runId,head:target.head} : undefined;
  const live = target?.kind === 'work' && target.live && target.runId && target.id
    ? {sessionId:target.id,runId:target.runId} : undefined;
  const pin = pinned?.scope === identity ? pinned.pin : target?.kind === 'lead' ? leadCandidate : fromWork;
  const [tree,chooseTree] = useState('');
  const sourceId = pin && JSON.stringify([identity,pin.runId,pin.head]);
  const source = sourceId && tree === sourceId ? 'candidate' : 'project';
  const treePin = source === 'candidate' ? pin : undefined;
  const list = useCallback((q:EditorQuery)=>book.list(q,treePin),[book,treePin?.runId,treePin?.head]);
  const [expanded,enlarge] = useState(false);
  const [cursor,move] = useState<Cursor>();
  const [comparisonView,set] = useState<Comparison>();
  const [search,focusSearch] = useState(0);
  const [diffBusy,loading] = useState(false);
  const surface = useRef<SurfaceHandle>(null);
  const latest = useRef(0);
  const tab = book.active;
  const split = comparisonView?.tab === tab ? comparisonView : undefined;
  const comparing = !!split;
  const compareTo = tab?.origin.candidate ?? pin;
  const mayCompare = tab && !tab.origin.live && (compareTo || (tab.conflict && !tab.origin.candidate));
  const cancelDiff = () => {latest.current++;set(undefined);loading(false);};
  const focus = () => requestAnimationFrame(()=>surface.current?.focus());
  const choose = (id:string) => {
    cancelDiff();
    book.choose(id);
    focus();
    if (book.active) void book.check(book.active);
  };
  const compare = async (row: BufferTab, candidate?: Candidate) => {
    const id = ++latest.current;
    loading(true);
    try {
      const next = await comparison(book,row,candidate);
      if (id !== latest.current || book.active !== row) return;
      book.message();
      set(next);
      focus();
    } catch(e) {
      if (id === latest.current) book.message(detail(e));
    } finally {
      if (id === latest.current) loading(false);
    }
  };
  const open = async (path:string, origin:Origin, diff = false, against?:Candidate) => {
    cancelDiff();
    const id = latest.current;
    const result = await book.open(path,origin);
    if (!result || id !== latest.current || result !== book.active) return;
    if (diff) void compare(result,against);
    else focus();
  };
  useLayoutEffect(()=>{
    if (request.search) focusSearch(request.nonce);
    if (request.candidate) {
      override({scope:identity,pin:request.candidate});
      chooseTree(JSON.stringify([identity,request.candidate.runId,request.candidate.head]));
    }
    if (request.path) void open(request.path,request.deleted ? {} : {candidate:request.candidate},request.compare,request.candidate);
    else if (!request.search && book.active) void book.check(book.active);
    return () => {latest.current++;book.cancelRead();};
  },[request.nonce]);
  useLayoutEffect(()=>{
    if (pinned && pinned.scope !== identity) override(undefined);
  },[identity,pinned]);
  useEffect(()=>{
    const validate = () => {
      if (!document.hidden && book.active && !book.loading) void book.check(book.active);
    };
    window.addEventListener('focus',validate);
    return ()=>window.removeEventListener('focus',validate);
  },[book]);
  // Never retarget a diff to a later revision or silently send the entire file.
  function cite() {
    try {
      const s = surface.current?.selected();
      if (!tab || !recipient || !s?.length) return;
      if (s.length>4000) throw Error(tr("请将选段缩短到 4000 字以内。"));
      if (!s.text.trim() || sensitiveReviewText(s.text) || sensitiveReviewText(tab.path))
        throw Error(tr("选段可能含有凭证或本机路径，请先移除再继续。"));
      const label = s.label ?? (tab.conflict ? tr("编辑器中的版本") : originLabel(tab));
      const lines = s.fromLine === s.toLine ? String(s.fromLine) : s.fromLine+'–'+s.toLine;
      quote(tr("参考文件 {0} · 第 {1} 行 · {2}",JSON.stringify(tab.path),lines,label)+'\n'+s.text);
      book.message('',tr("已加入 {0} 的草稿，尚未发送。",recipient));
      if (expanded || document.querySelector('[data-editor-dock="full"]')) hide();
    } catch(e) { book.message(detail(e)); }
  }
  function onKey(e:KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented || e.altKey) return;
    if (e.key === 'Escape') {
      if (e.target instanceof Element && e.target.closest('input,select,textarea,[role="dialog"]')) return;
      e.preventDefault();
      if (comparing || diffBusy) cancelDiff();
      else hide();
      return;
    }
    if (!(e.metaKey || e.ctrlKey) || !tab) return;
    if (e.key.toLowerCase() === 's' && !e.shiftKey) {
      e.preventDefault();
      if (!comparing && !book.loading && !diffBusy) void book.save(tab);
    } else if (e.key.toLowerCase() === 'w' && !e.shiftKey) {
      e.preventDefault();
      book.close(tab.id,approveDiscard);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const n = book.tabs.length;
      choose(book.tabs[(book.tabs.indexOf(tab)+(e.key==='PageUp'?-1:1)+n)%n].id);
    }
  }
  const compareLabel = comparing ? tr("退出对比") : tab?.conflict ? tr("对照磁盘文件") : tr("并排对比");
  return <Dock expanded={expanded} onKey={onKey}>
    <EditorWorkspace projectName={projectName}
      sourceKey={JSON.stringify([book.source.projectKey,treePin?.runId,treePin?.head,book.refreshTree])}
      candidateLabel={pin && version(pin)} source={source} list={list}
      onSource={value=>{book.cancelRead();chooseTree(value==='candidate' && sourceId || '');}}
      onOpen={path=>void open(path,{candidate:treePin})}
      onNew={async path=>{cancelDiff();await book.create(path);focus();}}
      tabs={book.tabs.map(t=>t===tab && comparing && !t.origin.candidate && !t.disk?.readOnly ? {...meta(t),readOnly:tr("对比模式只读，请退出对比后编辑。")} : meta(t))}
      activeId={tab?.id} onSelect={choose} onCloseTab={id=>book.close(id,approveDiscard)}
      onSave={()=>{if(tab && !comparing)void book.save(tab);}}
      onReload={()=>{if(tab){cancelDiff();void book.reload(tab,approveDiscard);}}}
      onFind={()=>surface.current?.find()} onQuote={cite} recipient={recipient}
      selection={tab?cursor:undefined} language={tab && languageName(tab.path)}
      eol={!split && tab ? (tab.disk?.eol ?? 'lf').toUpperCase() + (tab.disk?.bom?' · BOM':'') : undefined}
      loading={book.loading || diffBusy} error={book.error} notice={book.notice} onDismiss={()=>book.message()}
      expanded={expanded} onExpand={()=>enlarge(v=>!v)} onHide={hide} searchSignal={search}
      tools={tab && (mayCompare || comparing) && <button type="button" title={compareLabel} aria-label={compareLabel}
        className="size-7 inline-flex items-center justify-center shrink-0 rounded-md cursor-pointer text-ink-secondary hover:bg-hover"
        aria-pressed={comparing} disabled={book.loading || diffBusy || tab.saving}
        onClick={()=>comparing ? cancelDiff() : void compare(tab,compareTo)}>
        {comparing ? <X size={14}/> : <Columns2 size={14}/>}
      </button>}
      activity={<FileActivity key={identity+(live?.runId ?? pin?.runId ?? '')} book={book} client={client} live={live}
        pin={pin} at={target?.activityAt} open={(path,deleted)=>live ? void open(path,{live}) :
          void open(path,deleted?{}:{candidate:pin},true,pin)} />}>
      {tab && <CodeSurface handle={surface} tab={tab} onCursor={move} book={book} split={split}/>}
    </EditorWorkspace>
  </Dock>;
}
