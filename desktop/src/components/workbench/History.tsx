import { useEffect, useRef, useState } from 'react';
import { Search, Star, History } from 'lucide-react';
import type { ConversationSummary } from '../../shared/types';
import type { Entry } from '../consultations/sessions';
import { dateLabel, Highlight } from '../ConversationBar';
import { useWorkbench } from './index';
import { Panel } from '../deliverables/Panel';

const labels={lead:'主线',work:'工作',consult:'问问'};
type Result={entry:Entry;history?:ConversationSummary};
export function SessionSearch({items,leadId,historyOnly,close,open,pin,pinned,active}:{
  items:(q:string)=>Entry[];leadId:string;historyOnly:boolean;close:()=>void;
  open:(row:Result)=>void;pin:(e:Entry)=>void;pinned:string[];active:string;
}) {
  const shell=useWorkbench()!;
  const lead=shell.lead;
  const [query,search]=useState('');
  const [onlyLead,filter]=useState(historyOnly);
  const [result,show]=useState<{query:string;rows:ConversationSummary[];error?:string}>();
  const [cursor,move]=useState(0);
  const scroll=useRef<HTMLButtonElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const q=query.trim();
  useEffect(()=>{input.current?.focus();},[]);
  useEffect(()=>{
    let valid=true;
    show(undefined);
    const t=window.setTimeout(async()=>{
      try {
        const host=lead.current;
        if (!host || host.id!==leadId) throw Error();
        const rows=await host.list(q);
        if (valid && lead.current?.id===leadId) show({query:q,rows});
      } catch {
        if(valid) show({query:q,rows:[],error:'主线历史暂时无法读取，仍可打开当前项目的其他会话。'});
      }
    },q?150:0);
    return ()=>{valid=false;window.clearTimeout(t);};
  },[q,leadId,lead]);
  const found=result?.query===q ? result : undefined;
  const currentLead=found?.rows.find(r=>r.id===leadId);
  const rows:Result[]=items(q).filter(e=>!onlyLead || e.page==='lead').map(entry=>
    ({entry,history:entry.page==='lead'?currentLead:undefined}));
  if(currentLead && !rows.some(r=>r.history===currentLead)) {
    rows.unshift({entry:{id:leadId,key:'lead:'+leadId,title:currentLead.title,page:'lead',live:false,
      member:'',status:'',stamp:'',updated:0},history:currentLead});
  }
  for(const row of found?.rows ?? []) {
    if(row.id===leadId) continue;
    rows.push({history:row,entry:{key:'lead:'+row.id,page:'lead',id:row.id,title:row.title,member:'',live:false,
      status:'',stamp:'',updated:0}});
  }
  const index=Math.min(cursor,Math.max(rows.length-1,0));
  const disabled=(row:Result)=>row.entry.page==='lead' && row.entry.id!==leadId && !!lead.current?.busy;
  useEffect(()=>{scroll.current?.scrollIntoView({block:'nearest'});},[index,found,onlyLead]);
  return <Panel title="搜索会话" close={close}>
    <label className="rounded-xl border border-line px-3 py-2 flex gap-2 items-center focus-within:border-line-strong">
      <Search size={14} className="text-ink-muted"/>
      <input ref={input} type="search" autoComplete="off" aria-label="搜索项目会话"
        placeholder="搜索标题、成员、消息或计划" className="min-w-0 flex-1 outline-none"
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
      {['全部','主线历史'].map((label,i)=><button key={label} aria-pressed={onlyLead===!!i}
        className={'rounded-lg px-2.5 py-1.5 cursor-pointer '+(onlyLead===!!i?'bg-active text-ink':'text-ink-muted')}
        onClick={()=>{filter(!!i);move(0);}}>{label}</button>)}
      <span className="ml-auto text-ink-muted">当前项目</span>
    </div>
    <div className="max-h-[45vh] min-h-0 overflow-auto space-y-1">
      {!found && <p role="status" className="text-xs text-ink-secondary">正在查找主线历史…</p>}
      {found?.error && <p role="alert" className="text-xs text-warn">{found.error}</p>}
      {rows.map(({entry:e,history:h},i)=><div key={e.key}
        className={'flex items-center gap-1 rounded-xl hover:bg-hover pl-2 pr-1 '+(index===i?'bg-active':'')}>
        <button className="text-left flex-1 min-w-0 py-2 cursor-pointer disabled:opacity-60 disabled:cursor-default"
          ref={i===index?scroll:undefined} aria-current={e.key===active?'true':undefined}
          disabled={disabled(rows[i])} onFocus={()=>move(i)} onClick={()=>open(rows[i])}>
          <span className="flex items-center gap-2">
            <span className="text-ink-muted text-[11px] shrink-0">{labels[e.page]}</span>
            <span className="truncate font-medium"><Highlight text={e.title} query={q}/></span>
            {e.key===active && <span className="text-[11px] text-ok shrink-0">当前</span>}
            <span className="text-[11px] text-ink-muted ml-auto shrink-0">{h?dateLabel(h.updatedAt):e.member}</span>
          </span>
          {h && <span className="text-xs flex gap-2 text-warn">
            {!!h.pending && <span>{h.pending} 项待确认</span>}
            {!!h.pendingAssistance && <span>待协助 {h.pendingAssistance}</span>}
            {!!h.interruptedAssistance && <span>待恢复 {h.interruptedAssistance}</span>}
          </span>}
          <span className="block truncate text-xs text-ink-secondary mt-0.5">
            {h && h.count+' 条 · '}<Highlight text={h?.snippet || e.status || e.member || '暂无消息'} query={q}/>
          </span>
        </button>
        <button aria-label={(pinned.includes(e.key)?'取消收藏 ':'收藏 ')+e.title} aria-pressed={pinned.includes(e.key)}
          className="p-1.5 text-ink-muted hover:text-warn cursor-pointer" onClick={()=>pin(e)}>
          <Star size={14} fill={pinned.includes(e.key)?'currentColor':'none'}/></button>
      </div>)}
      {!rows.length && found && <p className="text-ink-muted py-3 text-center">没有匹配的会话</p>}
    </div>
    {lead.current?.busy && <p className="text-xs text-warn">当前任务结束后可切换其他主线。</p>}
    <p className="text-xs text-ink-muted"><History size={13} className="inline mr-1"/>主线可定位消息。工作与问问搜索已有的会话内容。</p>
  </Panel>;
}
