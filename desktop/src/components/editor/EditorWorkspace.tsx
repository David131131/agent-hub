import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown, FilePlus2, Files, FolderOpen, LoaderCircle, LockKeyhole, Maximize2, Minimize2,
  PanelLeft, RefreshCw, Save, Search, TextQuote, X,
} from 'lucide-react';
import { tr } from '../../i18n';
import type { EditorWorkspaceProps } from '../../shared/editor';
import { IconButton, row } from './Controls';
import { FileTree, type TreeCommand } from './FileTree';
import { EditorTabs } from './EditorTabs';
import { leaf } from './model';

type Props = EditorWorkspaceProps & { tools?: ReactNode; activity?: ReactNode; conflictAction?:ReactNode; referenceLabel?:string };

function SourcePicker({projectName,source,candidateLabel,onSource}:Props) {
  const candidate = source==='candidate';
  const current = projectName || tr("当前项目");
  const version = candidateLabel || tr("候选版本");
  if (!candidateLabel && !candidate) return <strong className="truncate font-medium" title={current}>{current}</strong>;
  return <label className="relative min-w-0 flex items-center gap-1 rounded-md px-1 py-1.5 hover:bg-hover focus-within:ring-1 ring-line-strong">
    {candidate && <LockKeyhole size={13} className="shrink-0"/>}
    <span className="min-w-0 truncate font-medium">{candidate ? version : current}</span>
    {candidate && <span className="shrink-0 text-ink-muted">{tr("只读")}</span>}
    <ChevronDown size={14} className="shrink-0 text-ink-muted"/>
    <select value={source} aria-label={tr("文件树来源")} title={candidate ? version : current}
      className="absolute inset-0 opacity-0 cursor-pointer w-full" onChange={e=>onSource(e.target.value==='project'?'project':'candidate')}>
      <option value="project">{tr("当前项目")} · {current}</option>
      <option value="candidate">{version} · {tr("只读")}</option>
    </select>
  </label>;
}

export function EditorWorkspace(props:Props) {
  const {sourceKey,source,activeId,tabs,expanded,selection,recipient,children,searchSignal,loading}=props;
  const active = tabs.find(t=>t.id===activeId);
  const readOnly = !!active?.readOnly || !!active?.candidate;
  const dirty = !!active?.dirty || !!active?.unsavedNew;
  const savable = dirty && !readOnly && !active?.conflict && !active?.saving && !loading;
  const canQuote=!!recipient && (selection?.length ?? 0)>0 && !loading;
  const quote = recipient ? tr("引用到 {0} 的草稿",recipient) : tr("当前没有可接收选段的会话");
  const panel=useId();
  const root=useRef<HTMLElement>(null);
  const toggle=useRef<HTMLButtonElement>(null);
  const [compact,narrow]=useState<boolean>();
  const [pinned,pin]=useState(true);
  const [drawer,show]=useState(false);
  const [intent,ask]=useState<{source:string;command:TreeCommand}>();
  const visible=compact===undefined ? false : compact ? drawer || !active : pinned;
  const overlay=compact && visible && !!active;
  const command=intent?.source===sourceKey ? intent.command : undefined;
  useLayoutEffect(()=>{
    const el=root.current!;
    const update=()=>narrow(el.clientWidth<660);
    update();
    const observer=new ResizeObserver(update);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  function reveal(type:TreeCommand['type']) {
    if (compact) show(true);
    else pin(true);
    ask({source:sourceKey,command:{type}});
  }
  useLayoutEffect(()=>{ask(undefined);},[sourceKey]);
  useLayoutEffect(()=>{
    if (activeId) show(false);
  },[activeId]);
  useLayoutEffect(()=>{
    if (searchSignal>0) {show(true);pin(true);ask({source:sourceKey,command:{type:'search'}});}
  },[searchSignal]);

  function closeDrawer() {
    if (compact) {
      show(false);
      if (root.current?.querySelector('aside')?.contains(document.activeElement)) toggle.current?.focus();
    }
  }
  function toggleFiles() {
    if (!visible) reveal('search');
    else if (compact) show(false);
    else pin(false);
  }
  const shade=overlay?'absolute left-0 inset-y-0 z-10 w-[min(310px,86%)] shadow-xl':
    compact?'w-full':'w-[clamp(185px,24%,252px)]';
  const message=props.error || props.notice;
  const selected = active && (source==='candidate')===!!active.candidate ? active.path : undefined;
  return <section ref={root} aria-label={tr("编辑器")} data-editor-workspace=""
    className="app-no-drag flex h-full w-full flex-col overflow-hidden min-h-0 min-w-0 bg-surface text-ink text-xs [overflow-wrap:anywhere]">
    <header className="shrink-0 flex gap-1 items-center px-2 h-10">
      <button ref={toggle} type="button" className={'inline-grid place-items-center shrink-0 size-7 '+row+
        (visible?' bg-active':' text-ink-secondary')} aria-expanded={visible}
        aria-label={tr("切换文件树")} title={tr("切换文件树")} disabled={compact && !active}
        onClick={toggleFiles}><PanelLeft size={15}/></button>
      <SourcePicker {...props} onSource={s=>{ask(undefined);pin(true);show(true);props.onSource(s);}}/>
      <div className="ml-auto flex shrink-0 items-center">
        {props.headerTools}
        {!visible && <IconButton label={tr("搜索文件名")} onClick={()=>reveal('search')}><Search size={15}/></IconButton>}
        {source==='project' && <IconButton label={tr("新建文件")} onClick={()=>reveal('new')}><FilePlus2 size={15}/></IconButton>}
        <IconButton label={expanded ? tr("还原编辑区") : tr("放大编辑区")} onClick={props.onExpand}>
          {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
        </IconButton>
        <IconButton label={tr("收起编辑器")} onClick={props.onHide}><X size={16}/></IconButton>
      </div>
    </header>
    {message && <div role={props.error?'alert':'status'} className={'shrink-0 flex items-start gap-2 px-3 py-1 '+
      (props.error?'bg-err-soft text-err':'bg-activity-soft text-ink-secondary')}>
      <p className="flex-1 py-1.5 max-h-20 overflow-auto select-text whitespace-pre-wrap">{message}</p>
      <IconButton label={tr("关闭提示")} onClick={props.onDismiss}><X size={14}/></IconButton>
    </div>}
    <div className="relative min-h-0 flex-1 flex">
      {overlay && <button type="button" tabIndex={-1} className="absolute inset-0 z-10 bg-black/15" aria-label={tr("关闭文件树")}
        onClick={()=>{show(false);toggle.current?.focus();}}/>}
      <aside aria-label={tr("文件树")} hidden={!visible} className={'min-h-0 shrink-0 bg-canvas '+shade}>
        <FileTree key={sourceKey} visible={visible} command={command} selected={selected} list={props.list}
          onOpen={path=>{props.onOpen(path);closeDrawer();}}
          onNew={source==='candidate'?undefined:props.onNew}
          close={closeDrawer}/>
      </aside>
      <div className={'min-w-0 flex-1 flex flex-col min-h-0 '+(compact && !active?'hidden':'')} inert={overlay}>
        {!!tabs.length && <EditorTabs panel={panel} tabs={tabs} activeId={activeId} onSelect={props.onSelect} onCloseTab={props.onCloseTab}/>}
        {props.activity}
        {active && <div className="shrink-0 flex px-2 items-center gap-1 h-9">
          <span title={active.path} dir="rtl" className="truncate min-w-0 flex-1 text-left text-ink-muted select-text">
            <bdi>{active.path}</bdi>
          </span>
          {readOnly && <span title={active.readOnly} className="inline-flex gap-1 items-center shrink-0 text-ink-secondary">
            <LockKeyhole size={12}/>{tr("只读")}
          </span>}
          {props.tools}
          <IconButton label={tr("在文件中查找")} disabled={loading} onClick={props.onFind}><Search size={14}/></IconButton>
          <IconButton label={tr("重新读取文件")} disabled={active.saving||loading||(active.unsavedNew && !active.conflict)} onClick={props.onReload}><RefreshCw size={14}/></IconButton>
          {!readOnly && <button type="button" className={'flex shrink-0 gap-1.5 items-center h-7 px-2 '+row+(savable?' bg-active font-medium':'')}
            disabled={!savable} onClick={props.onSave}>
            {active.saving ? <LoaderCircle size={13} className="motion-safe:animate-spin"/> : <Save size={13}/>}
            {active.saving?tr("保存中"):tr("保存")}
          </button>}
        </div>}
        {(active?.conflict || active?.readOnly) && <div role={active.conflict?'alert':'status'}
          className={'px-3 py-1.5 max-h-32 overflow-auto whitespace-pre-wrap select-text shrink-0 '+
            (active.conflict?'text-warn bg-warn-soft':'text-ink-secondary bg-canvas')}>
          {active.conflict || active.readOnly}
          {active.conflict && props.conflictAction}
        </div>}
        {loading && <p className="flex gap-1.5 px-3 py-1 items-center text-ink-muted" role="status">
          <LoaderCircle size={12} className="motion-safe:animate-spin"/>{tr("正在加载…")}
        </p>}
        <div id={panel} role={active?'tabpanel':undefined} aria-label={active?.path}
          className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
          {children}
          {!active && !loading && <div className="absolute inset-0 grid place-content-center justify-items-center text-ink-secondary gap-3">
            <Files size={26} strokeWidth={1.3} className="text-ink-muted"/>
            <p>{tr("选择文件开始浏览")}</p>
            <button type="button" onClick={()=>reveal('search')} className={'flex items-center gap-1.5 px-2 py-1.5 bg-hover '+row}>
              <FolderOpen size={14}/>{tr("搜索文件名")}
            </button>
          </div>}
        </div>
        {active && <footer className="shrink-0 min-w-0 flex gap-2 items-center h-9 px-2 bg-canvas text-ink-secondary text-[11px] tabular-nums">
          <span className="min-w-0 truncate" title={[leaf(active.path),props.referenceLabel].filter(Boolean).join(' · ')}>
            {[props.referenceLabel,selection && tr("行 {0}，列 {1}",selection.line,selection.column),
              selection?.length ? tr("已选 {0} 字符",selection.length):'',props.language,props.eol].filter(Boolean).join(' · ')}
          </span>
          <button type="button" disabled={!canQuote}
            onMouseDown={e=>e.preventDefault()} onClick={props.onQuote} title={quote} aria-label={quote}
            className={'ml-auto flex shrink-0 max-w-[48%] items-center gap-1.5 px-2 h-7 text-xs '+row+
              (canQuote?' text-ink bg-active':'')}>
            <TextQuote size={14} className="shrink-0"/>
            <span className="truncate">{recipient?tr("引用到 {0} 草稿",recipient):tr("引用选段")}</span>
          </button>
        </footer>}
      </div>
    </div>
  </section>;
}
