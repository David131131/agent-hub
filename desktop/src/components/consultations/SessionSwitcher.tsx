import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../workbench';
import { SessionSearch } from '../workbench/History';
import { matches } from './model';
import { matching } from '../workSessions/model';
import type { ConversationSummary } from '../../shared/types';
import { createPortal } from 'react-dom';
import { BriefcaseBusiness, ChevronDown, ChevronRight, History, ListFilter, MessageCircle, Search, Star, Users } from 'lucide-react';
import type { ConsultationState } from '../../shared/consultations';
import type { WorkspaceState } from '../../shared/types';
import type { WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { directory, ordered, preferences, restore, unread, visit, type Entry, type Preferences } from './sessions';

type Props = {
  hasWork?: boolean; dock?: HTMLElement | null; workspace: WorkspaceState; state: ConsultationState; work?: WorkState;
  current: string; ready: boolean; intent: { current: number }; open: (entry: Entry) => void;
};
const kinds = {
  lead: { label: '主对话', icon: MessageCircle },
  consult: { label: '独立问问', icon: Users },
  work: { label: '工作会话', icon: BriefcaseBusiness },
};

function load(key: string) {
  try { return preferences(localStorage.getItem(key)); } catch { return preferences(null); }
}

export function SessionSwitcher({dock, hasWork, workspace, state, work, current, ready, intent, open}: Props) {
  const shell=useWorkbench();
  const lead=shell?.lead;
  const [creating,create]=useState(false);
  const [historyOnly,history]=useState(false);
  const [loaded,setLoaded]=useState<string>();
  const [old,setOld]=useState<ConversationSummary[]>([]);
  useEffect(()=>{
    const controls=lead?.current;
    if(!controls || controls.id!==workspace.conversationId) {setLoaded(workspace.conversationId);return;}
    let live=true;
    void controls.list('').then(rows=>{if(live)setOld(rows);},()=>{if(live)setOld([]);}).finally(()=>{if(live)setLoaded(workspace.conversationId);});
    return ()=>{live=false;};
  },[lead,workspace.conversationId]);
  const key = 'agent-hub:workspace:1:' + state.projectKey;
  const [prefs, set] = useState(() => load(key));
  const initialized = useRef(false);
  const [dialog, show] = useState(false);
  const [query, search] = useState('');
  // Streaming text and unrelated task events don't change the session list.
  const last = workspace.messages.at(-1);
  const entries = useMemo(() => {
    const items=directory(workspace,state,work);
    if (shell) {
      items[0].title=lead?.current?.id===workspace.conversationId ? lead.current.title : workspace.conversationTitle || '当前主线';
      for (const row of old) if(row.id!==workspace.conversationId)
        items.push({key:'lead:'+row.id,page:'lead',id:row.id,title:row.title,member:'主线',stamp:'',
          status:row.pendingAssistance ? '待协助' : row.interruptedAssistance ? '待恢复' : row.pending ? '待确认' : '',
          live:false,updated:Date.parse(row.updatedAt || '') || 0});
    }
    return items;
  }, [old,lead,!!shell,
    workspace.conversationId, workspace.conversationTitle, workspace.phase, workspace.activity, last?.id, last?.role, state, work,
  ]);
  const selected = entries.find(e => e.key === current);
  const recent = prefs.recent.find(k => k !== current && entries.some(e => e.key === k));
  const previous = entries.find(e => e.key === recent);
  const sorted = useMemo(() => ordered(entries,prefs,current), [entries,prefs,current]);
  const unreadCount = entries.filter(e => unread(e,prefs,current)).length;

  function save(next: Preferences) {
    const data = JSON.stringify(next);
    if (data === JSON.stringify(prefs)) return;
    set(next);
    try { localStorage.setItem(key, data); } catch { /* private windows still support in-memory navigation */ }
  }
  useEffect(() => {
    if (!ready) return;
    const first = !initialized.current;
    initialized.current = true;
    if (first && !intent.current && shell?.command?.type!=='jump') {
      const saved = restore(prefs,entries,workspace.conversationId,work?.projectKey);
      if (saved && saved.key !== current) {
        open(saved);
        return;
      }
    }
    const next=visit(prefs, entries, current, workspace.conversationId, work?.projectKey, first && !prefs.conversation);
    if (shell) {
      next.pinned=prefs.pinned.filter(k=>k.startsWith('lead:') || next.pinned.includes(k));
      next.recent=[...new Set([...(selected?[current]:[]),...prefs.recent.filter(k=>k.startsWith('lead:') || next.recent.includes(k))])].slice(0,20);
    }
    save(next);
  }, [ready, entries, current]);

  function choose(entry: Entry, match?:ConversationSummary) {
    const row=match || (entry.page==='lead' && entry.id!==workspace.conversationId ? old.find(r=>r.id===entry.id) : undefined);
    if (entry.page==='lead' && entry.id!==workspace.conversationId && (!row || !lead?.current || lead.current.busy)) {
      list(true);
      return;
    }
    show(false);
    open(entry);
    if (row) lead?.current?.select(row);
  }
  function list(only=false) { search('');history(only);show(true); }
  function start(page: Entry['page']) {
    create(false);
    open({...entries[0],id:page==='lead'?workspace.conversationId:'',page});
    if(page==='lead') lead?.current?.create();
  }
  const request=shell?.command;
  useEffect(()=>{
    if (!shell || !request || request.dir!==shell.dir) return;
    if ((request.type==='last' || (request.type==='jump' && request.key?.startsWith('lead:'))) && loaded!==workspace.conversationId) return;
    if (request.type==='jump' && !ready && request.key?.startsWith('work:') && !work) return;
    shell.consume();
    if(request.type==='new') create(true);
    else if (request.type==='last') previous ? choose(previous) : list();
    else if (request.type==='jump') {
      const selected=entries.find(e=>e.key===request.key);
      if (selected) choose(selected);
      else list();
    } else list(request.type==='history');
  },[request,ready,!!work,loaded]);
  function pin(item: Entry) {
    const pinned = prefs.pinned.includes(item.key)
      ? prefs.pinned.filter(k => k !== item.key) : [...prefs.pinned,item.key];
    save({...prefs, pinned});
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || (event.altKey && !shell) ||
          !(event.ctrlKey || event.metaKey) || (event.key.toLowerCase() !== 'k' && event.code!=='KeyK') || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!event.shiftKey) list(event.altKey);
      else if (previous) choose(previous);
    };
    window.addEventListener('keydown',shortcut);
    return () => window.removeEventListener('keydown',shortcut);
  }, [previous, open]);

  function row(entry: Entry, compact: boolean) {
    const { icon: Icon } = kinds[entry.page];
    const label=shell ? {lead:'主线',work:'工作',consult:'问问'}[entry.page] : kinds[entry.page].label;
    const active = current === entry.key;
    const favorite = prefs.pinned.includes(entry.key);
    const hasNew = unread(entry,prefs,current);
    const title = [label, entry.member, entry.title, entry.status].filter(Boolean).join(' · ');
    return <div key={entry.key} className={'group flex min-w-0 items-center rounded-lg ' + (active ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover')}>
      <button type="button" className="flex flex-1 min-w-0 gap-1.5 items-center cursor-pointer px-1.5 py-1.5 rounded-lg text-left"
        aria-label={'切换到' + label + ' · ' + entry.title + (hasNew ? '，未读' : '')}
        aria-current={active ? 'true' : undefined} title={title} onClick={()=>choose(entry)}>
        {shell ? <span className={'text-[10px] shrink-0 '+(entry.live?'text-activity':'text-ink-muted')}>{label}</span> :
          <Icon size={13} className={'shrink-0 ' + (entry.live ? 'text-activity' : '')}/>}
        <span className="min-w-0 flex-1">
          <span className="truncate block font-medium">{entry.title}</span>
          {shell && (entry.live || /等待|待接手|待协助|待恢复|待确认|失败|中断|受阻/.test(entry.status)) &&
            <span className={'truncate block text-[10px] '+(entry.live && !entry.status.includes('等待')?'text-activity':'text-warn')}>{entry.status}</span>}
          {!compact && <span className="truncate block text-xs text-ink-muted">{[label, entry.member, entry.status].filter(Boolean).join(' · ')}</span>}
        </span>
        {hasNew && <span className="size-1.5 rounded-full bg-activity shrink-0" aria-label="未读"/>}
      </button>
      <button type="button" aria-label={(favorite ? '取消收藏 ' : '收藏 ') + entry.title} aria-pressed={favorite}
        className={'rounded-md cursor-pointer p-1 mr-0.5 hover:bg-hover ' +
          (favorite ? 'text-warn' : compact ? 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100' : 'text-ink-muted')}
        onClick={() => pin(entry)}><Star size={13} fill={favorite?'currentColor':'none'}/></button>
    </div>;
  }

  const quick = [...new Set([entries[0], ...(selected ? [selected] : []), ...sorted])].slice(0,shell?8:5);
  const snapshot=JSON.stringify(quick.map(e=>({key:e.key,title:e.title,member:e.member,kind:e.page,
    live:e.live,status:e.status,unread:unread(e,prefs,current),favorite:prefs.pinned.includes(e.key)})));
  const cache=shell?.cache;
  useEffect(()=>{cache?.(JSON.parse(snapshot));},[snapshot,cache]);
  if (shell) return <>
    {dock && createPortal(<div data-session-dock="" data-session-switcher="" className="app-no-drag pl-2 py-1 text-xs">
      {quick.map(e=>row(e,true))}
      <div className="flex items-center justify-between text-ink-muted">
        <button className="cursor-pointer hover:text-ink py-1.5 px-2 text-[11px]" aria-label="切换会话"
          onClick={()=>list()}>全部会话 {entries.length}{!!unreadCount && ' · '+unreadCount+' 未读'}</button>
        <button className="cursor-pointer p-1 hover:text-ink disabled:opacity-40" disabled={!previous}
          aria-label="上次会话" title="上次会话 · ⌘ / Ctrl + Shift + K" onClick={()=>previous && choose(previous)}><History size={13}/></button>
      </div>
    </div>,dock)}
    {creating && <Panel title="新建会话" close={()=>create(false)}>
      <div className="space-y-1.5">
        {(['lead','work','consult'] as const).map(page=>{
          const disabled=page==='lead' ? !lead?.current?.canCreate || lead.current.busy : page==='work' && !hasWork;
          return <button key={page} disabled={disabled} type="button" onClick={()=>start(page)}
            className="block w-full text-left rounded-xl p-3 cursor-pointer hover:bg-hover disabled:opacity-50 disabled:cursor-default">
            <strong>{{lead:'主线',work:'工作',consult:'问问'}[page]}</strong>
            <p className="text-xs mt-1 text-ink-secondary">{page==='lead' ? disabled ?
              '请先完成当前主线任务，或直接使用空白主线。' : '与负责人讨论目标、规划和协调任务。' :
              page==='work' ? hasWork ? '选一位成员持续修改副本，审阅后再采纳。' : '当前无法使用工作会话。' :
              '只读咨询一位成员，独立于原任务。'}</p>
          </button>;
        })}
      </div>
    </Panel>}
    {dialog && <SessionSearch leadId={workspace.conversationId} close={()=>show(false)}
      historyOnly={historyOnly} active={current} open={r=>choose(r.entry,r.history)} pin={pin} pinned={prefs.pinned}
      items={query=>{
        const q=query.toLowerCase();
        const topics=new Map(state.topics.map(t=>[t.id,t]));
        const workers=new Map(work?.sessions.map(s=>[s.id,s]));
        return sorted.filter(e=>{
          if(e.page==='lead' && e.id!==workspace.conversationId) return false;
          if(!q || [e.title,e.member,e.status,{lead:'主线',work:'工作',consult:'问问'}[e.page]].join(' ').toLowerCase().includes(q)) return true;
          const topic=e.page==='consult' && topics.get(e.id);
          const row=e.page==='work' && workers.get(e.id);
          return !!((topic && matches(topic,q)) || (row && matching(row,q)));
        });
      }}/>}
  </>;
  const results = dialog ? sorted.filter(e => [kinds[e.page].label,e.member,e.title,e.status].join(' ').toLowerCase().includes(query.trim().toLowerCase())) : [];
  return <>
    <Button size="sm" variant="ghost" data-session-switcher="" aria-label="切换会话" title="切换会话  ⌘ / Ctrl + K" onClick={()=>list()} className="shrink-0">
      <ListFilter size={14}/>切换{unreadCount > 0 && <span className="text-activity">{unreadCount}</span>}
    </Button>
    <Button size="sm" className="shrink-0 !px-1.5" variant="ghost" aria-label="上次会话"
      title={'上次会话  ⌘ / Ctrl + Shift + K' + (previous ? ' · ' + previous.title : '')}
      disabled={!previous} onClick={()=>previous && choose(previous)}><History size={14}/></Button>
    {dock && createPortal(<div data-session-dock="" className="app-no-drag w-full min-w-0 text-xs py-1"
      onClick={e=>e.stopPropagation()}>
      <div className="flex items-center gap-1">
        <button type="button" className="flex flex-1 items-center gap-1 cursor-pointer rounded-md py-1 px-1 text-ink-muted hover:text-ink"
          aria-expanded={!prefs.collapsed} aria-label="项目会话" onClick={()=>save({...prefs,collapsed:!prefs.collapsed})}>
          {prefs.collapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}会话
          {!!unreadCount && <span className="text-activity">{unreadCount} 未读</span>}
        </button>
        <button type="button" className="px-1 py-1 rounded-md hover:bg-hover cursor-pointer text-ink-secondary"
          onClick={()=>list()} aria-label="全部项目会话">全部 {entries.length}</button>
      </div>
      {!prefs.collapsed && quick.map(e => row(e,true))}
    </div>,dock)}
    {dialog && <Panel title="切换项目会话" close={()=>show(false)}>
      <label className="rounded-xl border border-line px-3 py-2 flex gap-2 items-center focus-within:border-line-strong">
        <Search size={14} className="text-ink-muted"/>
        <input type="search" autoFocus aria-label="搜索项目会话" placeholder="搜索成员、会话标题或状态"
          className="min-w-0 flex-1 outline-none" value={query} onChange={e=>search(e.target.value)}
          onKeyDown={e=>{ if (e.key==='Enter' && !e.nativeEvent.isComposing && results[0]) choose(results[0]); }}/>
      </label>
      <div className="max-h-[52vh] min-h-0 overflow-auto space-y-1">
        {results.map(e=>row(e,false))}
        {!results.length && <p className="text-ink-muted py-3">没有匹配的会话</p>}
      </div>
      <p className="text-xs text-ink-muted">收藏优先显示 · ⌘ / Ctrl + Shift + K 回到上次会话</p>
    </Panel>}
  </>;
}
