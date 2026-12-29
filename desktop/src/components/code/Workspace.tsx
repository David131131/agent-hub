import { useTransferBoundary } from '../inspection/useTransferBoundary';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Columns2, ListTree, SquareSplitHorizontal, X } from 'lucide-react';
import { tr } from '../../i18n';
import type { HubClient } from '../../shared/client';
import type { EditorQuery, EditorTab } from '../../shared/editor';
import { useWorkbench } from '../workbench';
import { useSourceQuote } from '../inspection/SourceDraft';
import { sensitiveReviewText } from '../workSessions/recovery';
import { EditorWorkspace } from '../editor';
import { type Cursor, type SurfaceHandle } from './CodeSurface';
import { EditorPanes, type PinnedPane } from './EditorPanes';
import { ToolBar, ToolFrame, Navigate, type ToolName } from '../development/Tools';
import { useTools } from '../development/useTools';
import { IconButton } from '../editor/Controls';
import { detail, FileBook, bufferId, modified, reason, type BufferTab, type Candidate, type Origin } from './book';
import { comparison, type Comparison, originLabel, version } from './compare';
import { languageName } from './languages';
import type { OpenFileRequest } from './useFilePanel';
import { Dock } from './Dock';
import { RecoveryShelf } from './RecoveryShelf';
import { FileActivity } from './Activity';
import { ConflictCopy } from './ConflictCopy';
import { Button } from '../ui/Button';
import { recentFile, rememberFile } from './recentFile';
import { workspacePreferences, useWorkspacePreferences } from '../../workspaceMode';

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
  const identity = JSON.stringify([target?.kind,target?.id,target?.runId,target?.candidateId,target?.head,
    target?.kind==='lead' && leadCandidate?.runId,target?.kind==='lead' && leadCandidate?.head]);
  const recovery = useWorkspacePreferences().recovery;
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
  const list = useCallback(async (query:EditorQuery, signal?:AbortSignal)=>{
    if (!signal || !client.cancelEditorSearch) return book.list(query,treePin);
    const ticket=crypto.randomUUID();
    const stop=()=>void client.cancelEditorSearch?.(ticket).catch(()=>{});
    signal.throwIfAborted();
    signal.addEventListener('abort',stop,{once:true});
    try {return await book.list({...query,ticket},treePin);}
    finally {signal.removeEventListener('abort',stop);}
  },[book,client,treePin?.runId,treePin?.head]);
  const [expanded,enlarge] = useState(false);
  const [neighbor,keep]=useState<PinnedPane>();
  const [cursor,move] = useState<Cursor>();
  const [review,ask] = useState<{text:string; identity:string; tab:BufferTab}>();
  const [quoting,sending]=useState(false);
  const committed=useTransferBoundary();
  const transfer=useRef<symbol | undefined>(undefined);
  const selectedFor=useRef(identity);
  const activeIdentity=useRef(identity);
  useLayoutEffect(()=>{ activeIdentity.current=identity; },[identity]);
  const onCursor=useCallback((position:Cursor)=>{
    selectedFor.current=activeIdentity.current;
    move(position);
    ask(undefined);
  },[]);
  const [comparisonView,set] = useState<Comparison>();
  const [search,focusSearch] = useState(0);
  const [diffBusy,loading] = useState(false);
  const surface = useRef<SurfaceHandle>(null);
  const latest = useRef(0);
  const tab = book.active;
  function closeTab(id:string) {
    book.close(id,approveDiscard);
    if (!book.active) rememberFile(recovery,book.source.projectKey);
  }
  const split = comparisonView?.tab === tab ? comparisonView : undefined;
  const comparing = !!split;
  useLayoutEffect(()=>{
    sending(false);
    ask(undefined);
    return ()=>{transfer.current=undefined;};
  },[tab,split,identity,recipient,request.nonce]);
  const compareTo = tab?.origin.candidate ?? pin;
  const mayCompare = tab && !tab.origin.live && (compareTo || (tab.conflict && !tab.origin.candidate));
  const cancelDiff = () => {latest.current++;set(undefined);loading(false);};
  const focus = () => requestAnimationFrame(()=>surface.current?.focus());
  const swap = (id:string) => {
    if (neighbor?.id===id&&tab&&tab.id!==id)keep({id:tab.id,left:!neighbor.left});
  };
  function splitFiles() {
    if(!tab || comparing)return;
    if(neighbor){keep(undefined);return;}
    const second=book.tabs.find(t=>t!==tab);
    if(second)keep({id:second.id,left:false});
    else {
      keep({id:tab.id,left:true});
      book.message('',tr("打开另一个文件即可分屏编辑。"));
      focusSearch(v=>v+1);
    }
  }
  useLayoutEffect(()=>{
    if(neighbor&&!book.tabs.some(t=>t.id===neighbor.id))keep(undefined);
  },[neighbor,book.tabs.length]);
  const choose = (id:string) => {
    swap(id);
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
    swap(bufferId(path,origin));
    const result = await book.open(path,origin);
    if (!result || id !== latest.current || result !== book.active) return;
    if (diff) void compare(result,against);
    else focus();
    return result;
  };
  const tools=useTools(book,surface,cursor,open);
  const restricted=!!(treePin || tab?.origin.candidate || tab?.origin.live);
  function show(tool?:ToolName) {
    if(tool && tool!=='find'&&restricted){book.message(tr("请先切回当前项目文件。"));return;}
    tools.show(tool);
  }
  useLayoutEffect(()=>{
    book.toolsRunning=tools.running||tools.terminals>0;
    return ()=>{book.toolsRunning=false;};
  },[book,tools.running,tools.terminals]);
  function closeEditor() {
    if((tools.running||tools.terminals)&&!window.confirm(tr("关闭工作区会停止其中的终端和试运行。继续关闭？")))return;
    hide();
  }
  function diagnostic(text:string) {
    if(!recipient)return;
    try{
      if(sensitiveReviewText(text)||text.length>1600)throw Error(tr("选段可能含有凭证或本机路径，请先移除再继续。"));
      quote(tr("运行诊断 · 当前项目")+'\n'+text);
      book.message('',tr("已加入 {0} 的草稿，尚未发送。",recipient));
      if(expanded)enlarge(false);
    }catch(e){book.message(detail(e));}
  }
  useLayoutEffect(()=>{
    if(request.tool)show(request.tool);
    if (request.search) focusSearch(request.nonce);
    if (request.candidate) {
      override({scope:identity,pin:request.candidate});
      chooseTree(JSON.stringify([identity,request.candidate.runId,request.candidate.head]));
    }
    if (!request.path && (request.candidate || request.projectFiles)) {
      book.focusSource(request.candidate);
      if (!request.candidate) chooseTree('');
    }
    if (request.path) void open(request.path,request.deleted ? {} : {candidate:request.candidate},request.compare,request.candidate);
    else if (!request.search && book.active) void book.check(book.active);
    else if (!request.search && !request.candidate && !request.tool && !book.tabs.length) {
      const file=recentFile(workspacePreferences().recovery,book.source.projectKey);
      if (file) void book.open(file.path,{},{
        revision:file.revision,
        forget:()=>rememberFile(true,book.source.projectKey),
        enabled:()=>workspacePreferences().recovery &&
          recentFile(true,book.source.projectKey)?.at===file.at,
      });
    }
    return () => {latest.current++;book.cancelRead();};
  },[request.nonce]);
  useLayoutEffect(()=>{
    if (tab && book.active===tab) rememberFile(recovery,book.source.projectKey,tab);
  },[book,recovery,tab,tab?.disk?.revision,tab?.conflict]);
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
  async function cite(approved?:string) {
    if (transfer.current) return;
    const ticket=transfer.current=Symbol();
    try {
      const s = surface.current?.selected();
      if (!tab || !recipient || !s?.length) return;
      if (s.length>4000) throw Error(tr("请将选段缩短到 4000 字以内。"));
      if (!s.text.trim() || sensitiveReviewText(s.text) || sensitiveReviewText(tab.path))
        throw Error(tr("选段可能含有凭证或本机路径，请先移除再继续。"));
      const selectedCandidate=split ? (s.side==='right' ? split.candidate : undefined) : tab.origin.candidate;
      const sessionPin=target?.kind==='lead' ? leadCandidate : fromWork;
      const differentVersion=selectedFor.current!==identity ||
        (selectedCandidate && (selectedCandidate.runId!==sessionPin?.runId || selectedCandidate.head!==sessionPin.head)) ||
        (tab.origin.live && (tab.origin.live.sessionId!==live?.sessionId || tab.origin.live.runId!==live.runId));
      const label = s.label ?? (tab.conflict && !tab.origin.live && !tab.origin.candidate ? tr("编辑器中的版本") : originLabel(tab));
      const lines = s.fromLine === s.toLine ? String(s.fromLine) : s.fromLine+'–'+s.toLine;
      const runId=selectedCandidate?.runId ?? tab.origin.live?.runId;
      const versionLabel=runId ? label + ' · ' + runId : label;
      const text=tr("参考文件 {0} · 第 {1} 行 · {2}",JSON.stringify(tab.path),lines,versionLabel)+'\n'+s.text;
      if (differentVersion && !approved) {
        ask({text,identity,tab});
        return;
      }
      if (approved && approved!==text) throw Error(tr("选段已变化，请重新选择。"));
      if (selectedCandidate || tab.origin.live) {
        sending(true);
        const checked = await book.read(tab.path,{candidate:selectedCandidate,live:tab.origin.live});
        await committed();
        if (transfer.current!==ticket || tab!==book.active) return;
        const selected=surface.current?.selected();
        if (checked.text!==(split ? split.right.text : tab.text) || !selected ||
            selected.text!==s.text || selected.side!==s.side || selected.fromLine!==s.fromLine || selected.toLine!==s.toLine)
          throw Error(tr("选段已变化，请重新选择。"));
      }
      quote(text);
      ask(undefined);
      book.message('',tr("已加入 {0} 的草稿，尚未发送。",recipient));
      if (expanded || document.querySelector('[data-editor-dock="full"]')) {
        if(!tools.running&&!tools.terminals)hide();
        else enlarge(false);
      }
    } catch(e) { if(transfer.current===ticket)book.message(detail(e)); }
    finally { if(transfer.current===ticket){sending(false);transfer.current=undefined;} }
  }
  function onKey(e:KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return;
    const mod=e.metaKey||e.ctrlKey;
    if(e.altKey){
      if(e.key==='ArrowLeft'&&tools.back){e.preventDefault();tools.back();}
      if(e.key==='ArrowRight'&&tools.forward){e.preventDefault();tools.forward();}
      return;
    }
    if(mod&&e.shiftKey&&e.key.toLowerCase()==='o'&&tab){
      e.preventDefault();tools.show('find','outline');return;
    }
    if(mod&&e.key==='\\'&&tab){
      e.preventDefault();splitFiles();return;
    }
    if(e.key==='F12'&&tab&&!comparing&&!tab.origin.live){
      e.preventDefault();tools.show('find','definition');return;
    }
    if(e.key==='F9'&&tab&&cursor&&!restricted&&!comparing){
      e.preventDefault();tools.toggle({path:tab.path,line:cursor.line});return;
    }
    if(e.ctrlKey&&!e.shiftKey&&e.key.toLowerCase()==='g'&&tab){
      e.preventDefault();surface.current?.goToLine();return;
    }
    if (e.key === 'Escape') {
      if (e.target instanceof Element && e.target.closest('input,select,textarea,[role="dialog"]')) return;
      e.preventDefault();
      if (comparing || diffBusy) cancelDiff();
      else if(tools.tool)show(undefined);
      else closeEditor();
      return;
    }
    if (!(e.metaKey || e.ctrlKey) || !tab) return;
    if (e.key.toLowerCase() === 's' && !e.shiftKey) {
      e.preventDefault();
      if (!comparing && !book.loading && !diffBusy) void book.save(tab);
    } else if (e.key.toLowerCase() === 'w' && !e.shiftKey) {
      e.preventDefault();
      closeTab(tab.id);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const n = book.tabs.length;
      choose(book.tabs[(book.tabs.indexOf(tab)+(e.key==='PageUp'?-1:1)+n)%n].id);
    }
  }
  const compareLabel = comparing ? tr("退出对比") : tab?.conflict ? tr("对照磁盘文件") : tr("并排对比");
  return <Dock expanded={expanded} onKey={onKey}>
    <ToolFrame tool={tools.tool} choose={show} client={client} book={book} candidate={treePin}
      jump={tools.jump} search={tools.start} onTerminals={tools.count} onRunning={tools.onRunning}
      addDraft={diagnostic} recipient={recipient} points={tools.points} toggle={tools.toggle} onState={tools.onState}
      restricted={restricted}>
    <EditorWorkspace projectName={projectName}
      headerTools={<ToolBar tool={tools.tool} choose={show} running={tools.running} terminals={tools.terminals}
        restricted={restricted}/>}
      sourceKey={JSON.stringify([book.source.projectKey,treePin?.runId,treePin?.head,book.refreshTree])}
      candidateLabel={pin && version(pin)} source={source} list={list}
      onSource={value=>{
        cancelDiff();
        book.cancelRead();
        book.focusSource(value==='candidate'?pin:undefined);
        chooseTree(value==='candidate' && sourceId || '');
      }}
      onOpen={path=>void open(path,{candidate:treePin})}
      onNew={async path=>{cancelDiff();await book.create(path);focus();}}
      tabs={book.tabs.map(t=>t===tab && comparing && !t.origin.candidate && !t.disk?.readOnly ? {...meta(t),readOnly:tr("对比模式只读，请退出对比后编辑。")} : meta(t))}
      activeId={tab?.id} onSelect={choose} onCloseTab={closeTab}
      onSave={()=>{if(tab && !comparing)void book.save(tab);}}
      onReload={()=>{if(tab){cancelDiff();void book.reload(tab,approveDiscard);}}}
      onFind={()=>surface.current?.find()} onQuote={()=>void cite()} recipient={recipient}
      referenceLabel={tab && cursor?.length ? (cursor.label ?? (tab.conflict && !tab.origin.candidate && !tab.origin.live ? tr("编辑器中的版本") : originLabel(tab))) : undefined}
      selection={tab&&!quoting?cursor:undefined} language={tab && languageName(tab.path)}
      conflictAction={tab && !tab.origin.live && !tab.origin.candidate && modified(tab) && !treePin &&
        <ConflictCopy key={tab.id} book={book} tab={tab} compare={comparing?undefined:()=>void compare(tab)}
          done={()=>{cancelDiff();focus();}}/>}
      eol={!split && tab ? (tab.disk?.eol ?? 'lf').toUpperCase() + (tab.disk?.bom?' · BOM':'') : undefined}
      loading={book.loading || diffBusy} error={book.error} notice={book.notice} onDismiss={()=>book.message()}
      expanded={expanded} onExpand={()=>enlarge(v=>!v)} onHide={closeEditor} searchSignal={search}
      tools={<>
        <Navigate back={tools.back} forward={tools.forward}/>
        {!comparing&&<>
          <IconButton label={tr("文件大纲")} onClick={()=>tools.show('find','outline')}><ListTree size={15}/></IconButton>
          <IconButton label={neighbor?tr("取消分屏"):tr("分屏编辑")} aria-pressed={!!neighbor}
            onClick={splitFiles} className={neighbor?'bg-active':''}><SquareSplitHorizontal size={14}/></IconButton>
        </>}
        {tab && (mayCompare || comparing) && <button type="button" title={compareLabel} aria-label={compareLabel}
        className="size-7 inline-flex items-center justify-center shrink-0 rounded-md cursor-pointer text-ink-secondary hover:bg-hover"
        aria-pressed={comparing} disabled={book.loading || diffBusy || tab.saving}
        onClick={()=>comparing ? cancelDiff() : void compare(tab,compareTo)}>
        {comparing ? <X size={14}/> : <Columns2 size={14}/>}
      </button>}</>}
      activity={<>
      {review && review.identity===identity && tab===review.tab && <div className="bg-warn-soft px-3 py-2 shrink-0 space-y-1">
        <p className="text-warn">{tr("会话或版本不同。请核对后再带给 {0}。",recipient)}</p>
        <pre className="max-h-20 overflow-auto break-all whitespace-pre-wrap select-text">{review.text}</pre>
        <div className="flex gap-2">
          <Button size="sm" disabled={quoting} onClick={()=>ask(undefined)}>{tr("取消")}</Button>
          <Button size="sm" disabled={quoting} onClick={()=>void cite(review.text)}>{tr("确认追加到草稿")}</Button>
        </div>
      </div>}
      {!treePin && client.editorRecovery && <RecoveryShelf book={book} client={client} ready={!diffBusy} onRestore={()=>{cancelDiff();focus();}}/>}
      <FileActivity key={JSON.stringify([identity,live?.runId,pin?.runId,pin?.head])} book={book} client={client} live={live}
        pin={pin} at={target?.activityAt} open={(path,deleted)=>live ? void open(path,{live}) :
          void open(path,deleted?{}:{candidate:pin},true,pin)} /></>}>
      <EditorPanes book={book} surface={surface} onCursor={onCursor} split={split} other={neighbor} select={choose}
        unpin={()=>keep(undefined)} debug={tools.debug} points={tools.points} toggle={tools.toggle}/>
    </EditorWorkspace>
    </ToolFrame>
  </Dock>;
}
