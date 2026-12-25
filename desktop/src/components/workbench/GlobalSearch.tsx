import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BriefcaseBusiness, Folder, LockKeyhole, MessageSquare, Search, X } from 'lucide-react';
import { tr } from '../../i18n/index.js';
import type { GlobalSearch, SearchKind, SearchStatus, WorkspaceHit, WorkspaceQuery, WorkspaceResults } from '../../shared/workspaceSearch';
import { dateLabel, Highlight } from '../ConversationBar';
import { emptyFilters, nextCursor, pageSize, searchRequest, type Filters } from './searchModel';

const icons = {project:Folder, lead:MessageSquare, work:BriefcaseBusiness, consult:LockKeyhole};
const kinds=():Record<SearchKind,string>=>({
  project:tr("项目"), lead:tr("主线"), work:tr("工作会话"), consult:tr("单独讨论"),
});
const statuses=():Record<SearchStatus,string>=>({
  waiting:tr("等你处理"), queued:tr("排队中"), review:tr("待审阅"), interrupted:tr("已中断"),
  running:tr("进行中"), failed:tr("失败"), idle:tr("空闲"),
});

type Response = {request: WorkspaceQuery; result?: WorkspaceResults; error?: string};
type Props = {
  api:GlobalSearch; query:string; search:(text:string)=>void; close:()=>void;
  opening:boolean; setOpening:(value:boolean)=>void;
};

export function GlobalResults({api, query, search, close, opening, setOpening}:Props) {
  const input=useRef<HTMLInputElement>(null);
  const selected=useRef<HTMLButtonElement>(null);
  const latest=useRef(api);
  const alive=useRef(false);
  const lock=useRef(false);
  const list=useId();
  const [filters,filter]=useState(emptyFilters);
  const [offset,page]=useState(0);
  const [index,move]=useState(0);
  const [generation,retry]=useState(0);
  const [members,updateMembers]=useState<string[]>([]);
  const [response,show]=useState<Response>();
  const [problem,fail]=useState('');
  const trimmed=query.trim();
  const previousQuery=useRef(trimmed);
  const request=useMemo(()=>searchRequest(trimmed,filters,offset),[trimmed,filters,offset,generation]);
  const current=response?.request===request ? response : undefined;
  const result=current?.result;
  const rows=result?.rows ?? [];
  const total=result?.total ?? 0;
  const cursor=nextCursor(index,'',rows.length);
  const hasFilters=Object.values(filters).some(Boolean);
  const source=kinds(), state=statuses();
  useLayoutEffect(()=>{latest.current=api;});
  useLayoutEffect(()=>{
    alive.current=true;
    input.current?.focus();
    return ()=>{alive.current=false;};
  },[]);
  useEffect(()=>{
    let valid=true;
    // Only typing is debounced. Scope, filter, retry and page changes can use a hot index immediately.
    const delay=request.query && request.query!==previousQuery.current ? 75 : 0;
    previousQuery.current=request.query;
    const timer=window.setTimeout(async()=>{
      try {
        const data=await latest.current.search(request);
        if (!valid) return;
        if (request.offset && request.offset>=data.total && !data.rows.length) {
          page(Math.max(0,Math.floor((data.total-1)/pageSize)*pageSize));
          return;
        }
        updateMembers(old=>[...new Set([...old,...data.members])]);
        show({request,result:data});
      } catch(e) {
        if(valid) show({request,error:e instanceof Error && e.message || tr("暂时无法搜索，请重试。")});
      }
    },delay);
    return ()=>{valid=false;window.clearTimeout(timer);};
  },[request]);
  useEffect(()=>{selected.current?.scrollIntoView({block:'nearest'});},[cursor,result]);

  function reset(next=0) {
    page(next);
    move(0);
    fail('');
    input.current?.focus();
  }
  async function open(hit:WorkspaceHit) {
    if (lock.current) return;
    lock.current=true;
    setOpening(true);
    fail('');
    try {
      await latest.current.open(hit);
      if (alive.current) close();
    } catch(e) {
      if (alive.current) fail(e instanceof Error && e.message || tr("暂时无法打开，请重试。"));
    } finally {
      lock.current=false;
      if (alive.current) {
        setOpening(false);
        requestAnimationFrame(()=>input.current?.focus());
      }
    }
  }
  function menu(key:keyof Filters, name:string, choices:Record<string,string>) {
    return <select aria-label={name} value={filters[key]} disabled={opening}
      className="min-w-0 cursor-pointer truncate rounded-lg h-8 text-xs px-1.5 bg-surface text-ink-secondary border border-line"
      onChange={e=>{filter({...filters,[key]:e.currentTarget.value});reset();}}>
      <option value="">{name}</option>
      {Object.entries(choices).map(([value,label])=><option key={value} value={value}>{label}</option>)}
    </select>;
  }
  return <div className="flex flex-col gap-3 min-h-0" data-global-results="">
    <label className="rounded-xl border border-line px-3 py-2 flex items-center gap-2 focus-within:border-line-strong">
      <Search size={14} className="text-ink-muted shrink-0"/>
      <input ref={input} autoComplete="off" maxLength={512} type="search" aria-label={tr("搜索所有项目")}
        role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={list}
        aria-activedescendant={rows.length ? list+'-'+cursor : undefined}
        placeholder={tr("搜索项目、会话或消息")} value={query} disabled={opening}
        className="flex-1 min-w-0 bg-transparent outline-none"
        onChange={e=>{search(e.target.value);reset();}}
        onKeyDown={e=>{
          if (e.nativeEvent.isComposing || e.keyCode===229 || opening) return;
          if (e.key==='ArrowDown' || e.key==='ArrowUp') {
            e.preventDefault();
            move(nextCursor(cursor,e.key,rows.length));
          } else if (e.key==='Enter' && !e.repeat && rows[cursor]) {
            e.preventDefault();
            void open(rows[cursor]);
          } else if (e.key==='PageUp' && offset && result) {
            e.preventDefault();reset(offset-pageSize);
          } else if (e.key==='PageDown' && offset+pageSize<total) {
            e.preventDefault();reset(offset+pageSize);
          }
        }}/>
    </label>
    <div className="grid grid-cols-4 gap-1.5">
      {menu('kind',tr("所有来源"),source)}
      {menu('member',tr("所有成员"),Object.fromEntries(members.map(m=>[m,m])))}
      {menu('time',tr("不限时间"),{today:tr("今天"),week:tr("近 7 天"),month:tr("近 30 天")})}
      {menu('status',tr("所有状态"),state)}
    </div>
    <div className="flex items-center text-xs gap-1 text-ink-muted">
      <span role="status" className="truncate">{opening ? tr("正在打开…") : !current ? tr("正在搜索…") :
        result ? tr("共 {0} 项",total) : tr("搜索失败")}</span>
      {hasFilters && <button disabled={opening} type="button" className="inline-flex items-center gap-1 text-ink-secondary cursor-pointer ml-auto"
        onClick={()=>{filter(emptyFilters);reset();}}><X size={12}/>{tr("清除筛选")}</button>}
    </div>
    {(problem || current?.error) && <div role="alert" className="text-xs text-err max-h-20 overflow-auto break-words">
      {problem || current?.error}
      {current?.error && <button type="button" className="ml-2 underline cursor-pointer" onClick={()=>{input.current?.focus();retry(n=>n+1);}}>{tr("重试")}</button>}
    </div>}
    {result?.incomplete && <p className="text-xs text-warn">{tr("部分项目未能完整搜索，结果可能不全。")}</p>}
    <div role="listbox" id={list} aria-label={tr("跨项目搜索结果")} aria-busy={!current}
      className={'min-h-0 max-h-[39vh] overflow-y-auto space-y-1 '+
        (!current && (response?.result?.rows.length ?? 0)>3 ? 'h-[39vh]' : '')}>
      {rows.map((hit,i)=>{
        const Icon=icons[hit.kind];
        const date=hit.updatedAt>0 ? new Date(hit.updatedAt) : null;
        const stamp=date && Number.isFinite(date.getTime()) ? dateLabel(date.toISOString()) : tr("时间未知");
        return <button key={JSON.stringify([hit.projectKey,hit.kind,hit.id,hit.matchId,i])} type="button"
          id={list+'-'+i} disabled={opening} role="option" tabIndex={-1} aria-selected={cursor===i}
          title={hit.dir} ref={cursor===i?selected:undefined}
          className={'w-full rounded-xl px-2.5 py-2 text-left flex items-start gap-2.5 cursor-pointer hover:bg-hover '+(cursor===i?'bg-active':'')}
          onClick={()=>{move(i);void open(hit);}}>
          <Icon size={15} className="mt-0.5 shrink-0 text-ink-secondary"/>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="flex items-center gap-2">
              <span className="truncate font-medium"><Highlight text={hit.title || hit.projectName} query={trimmed}/></span>
              <span className="ml-auto shrink-0 text-[11px] text-ink-muted">{stamp}</span>
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-ink-muted">
              <span className="shrink-0">{source[hit.kind]}</span>
              <span className="truncate">{[hit.kind==='project'?hit.dir:hit.projectName,hit.member].filter(Boolean).join(' · ')}</span>
              <span className={'shrink-0 ml-auto '+(hit.status==='running'?'text-activity':hit.status==='failed'?'text-err':hit.status==='idle'?'':'text-warn')}>{state[hit.status]}</span>
            </span>
            {hit.snippet && <span className="block text-xs text-ink-secondary truncate"><Highlight text={hit.snippet} query={trimmed}/></span>}
          </span>
        </button>;
      })}
    </div>
    {result && !rows.length && <p className="text-xs text-ink-muted text-center pb-3">{tr("没有匹配的项目或会话")}</p>}
    <div className="flex items-center gap-2 text-[11px] text-ink-muted">
      <span className="truncate">{tr("↑ ↓ 选择 · Enter 打开")}</span>
      {total>pageSize && <>
        <button className="ml-auto cursor-pointer disabled:opacity-40" type="button" disabled={opening || !offset} onClick={()=>reset(offset-pageSize)}>{tr("上一页")}</button>
        <span>{offset+1}–{offset+rows.length} / {total}</span>
        <button className="cursor-pointer disabled:opacity-40" type="button" disabled={opening || offset+pageSize>=total} onClick={()=>reset(offset+pageSize)}>{tr("下一页")}</button>
      </>}
    </div>
  </div>;
}
