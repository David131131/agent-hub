import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { pinnedFirst } from '../../shared/pins';
import { Search, Pin, History } from 'lucide-react';
import type { ConversationSummary } from '../../shared/types';
import type { Entry } from '../consultations/sessions';
import { dateLabel, Highlight } from '../ConversationBar';
import { useWorkbench } from './index';
import { Panel } from '../deliverables/Panel';
import { labels, mergeResults, type Result } from './historyModel';

import { GlobalResults } from './GlobalSearch';
import { QuickActions, SearchScope, type Scope } from './SearchScope';
import { pageSize } from './searchModel';
export function SessionSearch({items,leadId,historyOnly,close,open,pin,pinned,active}:{
  items:(q:string)=>Entry[];leadId:string;historyOnly:boolean;close:()=>void;
  open:(row:Result)=>void;pin:(e:Entry)=>void;pinned:string[];active:string;
}) {
  const shell=useWorkbench()!;
  const lead=shell.lead;
  const api=shell.globalSearch;
  const [mode,select]=useState<Scope>('local');
  const [opening,setOpening]=useState(false);
  const scope=api ? mode : 'local';
  const [query,search]=useState('');
  const [onlyLead,filter]=useState(historyOnly);
  const [result,show]=useState<{query:string;rows:ConversationSummary[];error?:string}>();
  const [cursor,move]=useState(0);
  const scroll=useRef<HTMLButtonElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const q=query.trim();
  useEffect(()=>{input.current?.focus();},[scope]);
  useEffect(()=>{
    if (scope!=='local') return;
    let valid=true;
    show(undefined);
    const t=window.setTimeout(async()=>{
      try {
        const host=lead.current;
        if (!host || host.id!==leadId) throw Error();
        const rows=await host.list(q);
        if (valid && lead.current?.id===leadId) show({query:q,rows});
      } catch {
        if(valid) show({query:q,rows:[],error:tr("主线历史暂时无法读取，仍可打开当前项目的其他会话。")});
      }
    },q?150:0);
    return ()=>{valid=false;window.clearTimeout(t);};
  },[q,leadId,lead,scope]);
  const found=result?.query===q ? result : undefined;
  const rows = scope!=='local' ? [] : pinnedFirst(mergeResults(items(q),found?.rows ?? [],leadId,onlyLead), pinned, row=>row.entry.key);
  const pinnedKeys = new Set(pinned);
  const index=Math.min(cursor,Math.max(rows.length-1,0));
  const offset=Math.floor(index/pageSize)*pageSize;
  const end=Math.min(offset+pageSize,rows.length);
  const disabled=(row:Result)=>row.entry.page==='lead' && row.entry.id!==leadId && !!lead.current?.busy;
  useEffect(()=>{scroll.current?.scrollIntoView({block:'nearest'});},[index,found,onlyLead]);
  return <Panel title={tr("搜索会话")} close={close}>
    <div className="contents" onKeyDown={e=>{
      if (!api || opening || e.nativeEvent.isComposing || e.repeat || !(e.ctrlKey || e.metaKey) || e.code!=='KeyK') return;
      e.preventDefault();
      if (e.altKey) { select('local'); filter(true); move(0); }
      else select(scope==='local'?'all':scope==='all'?'actions':'local');
    }}>
    {api && <SearchScope scope={scope} select={select} disabled={opening}/>}
    {api && scope==='actions' ? <QuickActions api={api} close={close}/> :
      api && scope==='all' ? <GlobalResults api={api} query={query} search={search} close={close}
        opening={opening} setOpening={setOpening}/> : <>
    <label className="rounded-xl border border-line px-3 py-2 flex gap-2 items-center focus-within:border-line-strong">
      <Search size={14} className="text-ink-muted"/>
      <input ref={input} type="search" maxLength={512} autoComplete="off" aria-label={tr("搜索项目会话")}
        placeholder={tr("搜索标题、成员或消息")} className="min-w-0 flex-1 outline-none"
        value={query} onChange={e=>{search(e.target.value);move(0);}}
        onKeyDown={e=>{
          if (e.nativeEvent.isComposing || !rows.length) return;
          if (e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault();
            move((index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);
          }
          if(e.key==='Enter' && found && !disabled(rows[index])) {e.preventDefault();open(rows[index]);}
        }}/>
    </label>
    <div className="flex items-center text-xs gap-1">
      {[tr("全部"),tr("主线历史")].map((label,i)=><button key={label} aria-pressed={onlyLead===!!i}
        className={'rounded-lg px-2.5 py-1.5 cursor-pointer '+(onlyLead===!!i?'bg-active text-ink':'text-ink-muted')}
        onClick={()=>{filter(!!i);move(0);}}>{label}</button>)}
      {!api && <span className="ml-auto text-ink-muted">{tr("当前项目")}</span>}
    </div>
    <div className="max-h-[45vh] min-h-0 overflow-auto space-y-1">
      {!found && <p role="status" className="text-xs text-ink-secondary">{tr("正在查找主线历史…")}</p>}
      {found?.error && <p role="alert" className="text-xs text-warn">{found.error}</p>}
      {rows.slice(offset,end).map(({entry:e,history:h},i)=><div key={e.key}
        className={'flex items-center gap-1 rounded-xl hover:bg-hover pl-2 pr-1 '+(index===offset+i?'bg-active':'')}>
        <button className="text-left flex-1 min-w-0 py-2 cursor-pointer disabled:opacity-60 disabled:cursor-default"
          ref={offset+i===index?scroll:undefined} aria-current={e.key===active?'true':undefined}
          disabled={disabled(rows[offset+i])} onFocus={()=>move(offset+i)} onClick={()=>open(rows[offset+i])}>
          <span className="flex items-center gap-2">
            <span className="text-ink-muted text-[11px] shrink-0">{h && h.id!==leadId ? tr("历史主线") : shell.config && e.page==='consult' ? tr("单独讨论") : labels[e.page]}</span>
            <span className="truncate font-medium"><Highlight text={e.title} query={q}/></span>
            {e.key===active && <span className="text-[11px] text-ok shrink-0">{tr("当前")}</span>}
            <span className="text-[11px] text-ink-muted ml-auto max-w-[36%] truncate shrink-0">{h?dateLabel(h.updatedAt):e.member}</span>
          </span>
          {h && <span className="text-xs flex gap-2 text-warn">
            {!!h.pending && <span>{h.pending}{tr(" 项待确认")}</span>}
            {!!h.pendingAssistance && <span>{tr("待协助 ")}{h.pendingAssistance}</span>}
            {!!h.interruptedAssistance && <span>{tr("待恢复 ")}{h.interruptedAssistance}</span>}
          </span>}
          <span className="block truncate text-xs text-ink-secondary mt-0.5">
            {h && h.count+tr(" 条 · ")}<Highlight text={h?.snippet || e.status || (e.page==='consult'?tr("只读咨询"):e.member) || tr("暂无消息")} query={q}/>
          </span>
        </button>
        <button aria-label={(pinnedKeys.has(e.key)?tr("取消置顶 "):tr("置顶 "))+e.title} aria-pressed={pinnedKeys.has(e.key)}
          title={pinnedKeys.has(e.key)?tr("取消置顶聊天"):tr("置顶聊天")}
          className="p-1.5 text-ink-muted hover:text-ink cursor-pointer" onClick={()=>pin(e)}>
          <Pin size={14} fill={pinnedKeys.has(e.key)?'currentColor':'none'}/></button>
      </div>)}
      {!rows.length && found && <p className="text-ink-muted py-3 text-center">{tr("没有匹配的会话")}</p>}
    </div>
    {rows.length>pageSize && <div className="flex justify-between text-xs items-center text-ink-secondary">
      <button className="cursor-pointer disabled:opacity-40" disabled={!offset} onClick={()=>move(offset-pageSize)}>{tr("上一页")}</button>
      <span>{offset+1}–{end} / {rows.length}</span>
      <button className="cursor-pointer disabled:opacity-40" disabled={end===rows.length} onClick={()=>move(end)}>{tr("下一页")}</button>
    </div>}
    {lead.current?.busy && <p className="text-xs text-warn">{tr("当前任务结束后可切换其他主线。")}</p>}
    <p className="text-xs text-ink-muted"><History size={13} className="inline mr-1"/>{tr("主线可定位正文。工作和单独讨论只搜索已加载的消息。")}</p>
    </>}
    </div>
  </Panel>;
}
