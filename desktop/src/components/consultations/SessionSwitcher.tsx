import { pointFor, returnNotice } from './returnPoint';
import { ResumeCard } from './ResumeCard';
import { conversationTitle } from '../../shared/conversations';
import { language, tr } from '../../i18n/index.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { togglePin } from '../../shared/pins';
import { useWorkbench } from '../workbench';
import { agentMeta } from '../../shared/routing';
import { SessionLabel } from '../workbench/SessionLabel';
import { MemberPicker, type PickerActions } from '../workbench/MemberPicker';
import { SessionSearch } from '../workbench/History';
import { historyEntry, labels, localMatches } from '../workbench/historyModel';
import type { ConversationSummary } from '../../shared/types';
import { createPortal } from 'react-dom';
import { BriefcaseBusiness, ChevronDown, ChevronRight, History, ListFilter, MessageCircle, Search, Pin, Users, X } from 'lucide-react';
import type { ConsultationState } from '../../shared/consultations';
import type { WorkspaceState } from '../../shared/types';
import type { WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { directory, ordered, preferences, restore, unread, visit, type Entry, type Preferences } from './sessions';

type Props = {
  pickerActions?: PickerActions;
  waitingForWork?: boolean;
  hasWork?: boolean; dock?: HTMLElement | null; workspace: WorkspaceState; state: ConsultationState; work?: WorkState;
  current: string; ready: boolean; intent: { current: number }; open: (entry: Entry) => void;
};
const kinds = {
  lead: { get label() { return tr("主对话"); }, icon: MessageCircle },
  consult: { get label() { return tr("独立咨询"); }, icon: Users },
  work: { get label() { return tr("工作会话"); }, icon: BriefcaseBusiness },
};

function load(key: string) {
  try { return preferences(localStorage.getItem(key)); } catch { return preferences(null); }
}

export function SessionSwitcher({dock, pickerActions, waitingForWork, hasWork, workspace, state, work, current, ready, intent, open}: Props) {
  const shell=useWorkbench();
  const lead=shell?.lead;
  const [initial,prefer]=useState<string>();
  const previousPage=useRef(current);
  const [creating,create]=useState(false);
  const [historyOnly,history]=useState(false);
  const [loaded,setLoaded]=useState<string>();
  const [old,setOld]=useState<ConversationSummary[]>([]);
  useEffect(()=>{
    const controls=lead?.current;
    if (!lead) return;
    if (!controls || controls.id!==workspace.conversationId) {setLoaded(workspace.conversationId);return;}
    let live=true;
    void controls.list('').then(rows=>{if(live)setOld(rows);},()=>{if(live)setOld([]);}).finally(()=>{if(live)setLoaded(workspace.conversationId);});
    return ()=>{live=false;};
  },[lead,workspace.conversationId]);
  const key = 'agent-hub:workspace:1:' + state.projectKey;
  const [prefs, set] = useState(() => load(key));
  const [notice,notify] = useState<{at:string; text:string}>();
  const initialized = useRef(false);
  const [dialog, show] = useState(false);
  const [query, search] = useState('');
  // Streaming text and unrelated task events don't change the session list.
  const last = workspace.messages.at(-1);
  const locale = language();
  const entries = useMemo(() => {
    const items=directory(workspace,state,work);
    if (shell) {
      if (shell.config) {
        items[0].member=agentMeta(shell.config.lead).shortName;
        const people=new Map(work?.sessions.map(s=>[s.id,s.member]));
        for (const item of items) {
          const member=item.page==='work' && people.get(item.id);
          // The full execution label may contain model, service and engine.
          if (member && member.label.startsWith(agentMeta(member.id).name+' · '))
            item.member=agentMeta(member.id).name;
        }
        const counts=new Map<string,number>();
        const group=(e:Entry)=>JSON.stringify([e.page,e.member,e.title]);
        for (const e of items) counts.set(group(e),(counts.get(group(e))??0)+1);
        for (const e of items) if ((counts.get(group(e))??0)>1) e.title=e.id.slice(0,6)+' · '+e.title;
      }
      items[0].title=conversationTitle(workspace);
      for (const row of old) if(row.id!==workspace.conversationId) items.push(historyEntry(row));
    }
    return items;
  }, [locale,old,!!shell,shell?.config?.lead,workspace.requests,workspace.runId,workspace.notice,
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
    if (first && !intent.current && shell?.command?.type!=='jump' && shell?.command?.type!=='new') {
      const saved = restore(prefs,entries,workspace.conversationId,work?.projectKey);
      const text=returnNotice(prefs,saved,state,work);
      if(text) notify({at:saved?.key ?? current,text});
      if (saved && saved.key !== current) {
        open(saved);
        return;
      }
    }
    // Old lead summaries have no receipt marker. Do not store thousands of empty stamps.
    const tracked=shell ? entries.filter(e=>e.page!=='lead' || e.id===workspace.conversationId) : entries;
    const next=visit(prefs, tracked, current, workspace.conversationId, work?.projectKey, first && !prefs.conversation);
    if (shell) {
      next.pinned=prefs.pinned.filter(k=>k.startsWith('lead:') || next.pinned.includes(k));
      const recent=prefs.recent.filter(k=>k.startsWith('lead:') || next.recent.includes(k));
      next.recent=[...new Set(selected ? [current,...recent] : recent)].slice(0,20);
    }
    next.point=pointFor(selected,state,work);
    save(next);
  }, [ready, entries, current]);
  useEffect(()=>{if(notice && current!==notice.at)notify(undefined);},[current]);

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
    if(page==='lead' && lead?.current?.canCreate && !lead.current.busy) lead.current.create();
  }
  useEffect(()=>{
    if (previousPage.current!==current) create(false);
    previousPage.current=current;
  },[current]);
  const request=shell?.command;
  useEffect(()=>{
    if (!shell || !request || request.dir!==shell.dir) return;
    if ((request.type==='last' || (request.type==='jump' && request.key?.startsWith('lead:'))) && loaded!==workspace.conversationId) return;
    if (waitingForWork && (request.type==='last' || (request.type==='jump' && request.key?.startsWith('work:')))) return;
    shell.consume();
    if(request.type==='new') { prefer(request.key);create(true); }
    else if (request.type==='last') previous ? choose(previous) : list();
    else if (request.type==='jump') {
      const selected=entries.find(e=>e.key===request.key);
      if (selected) choose(selected);
      else list();
    } else list(request.type==='history');
  },[request,waitingForWork,loaded]);
  function pin(item: Entry) {
    hold([]);
    save({...prefs, pinned: togglePin(prefs.pinned, item.key)});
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
    const past = entry.page==='lead' && entry.id!==workspace.conversationId;
    const label = shell ? past ? tr("历史") : shell.config && entry.page==='consult' ? tr("单独讨论") : labels[entry.page] : kinds[entry.page].label;
    const active = current === entry.key;
    const favorite = prefs.pinned.includes(entry.key);
    const hasNew = unread(entry,prefs,current);
    const title = [label, entry.member, entry.title, entry.status].filter(Boolean).join(' · ');
    return <div key={entry.key} className={'group flex min-w-0 items-center rounded-lg ' + (active ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover')}>
      <button type="button" className="flex flex-1 min-w-0 gap-1.5 items-center cursor-pointer px-1.5 py-1.5 rounded-lg text-left"
        aria-label={tr("切换到") + label + ' · ' + entry.title + (hasNew ? tr("，未读") : '')}
        aria-current={active ? 'true' : undefined} title={title} onClick={()=>choose(entry)}>
        {shell?.config && compact ? <SessionLabel kind={entry.page} {...entry}/> : <>
        {shell ? <span className={'text-[10px] shrink-0 '+(entry.live?'text-activity':'text-ink-muted')}>{label}</span> :
          <Icon size={13} className={'shrink-0 ' + (entry.live ? 'text-activity' : '')}/>}
        <span className="min-w-0 flex-1">
          <span className="truncate block font-medium">{entry.title}</span>
          {shell && (entry.live || entry.showStatus) &&
            <span className={'truncate block text-[10px] '+(entry.live && !entry.waiting?'text-activity':'text-warn')}>{entry.status}</span>}
          {!compact && <span className="truncate block text-xs text-ink-muted">{[label, entry.member, entry.status].filter(Boolean).join(' · ')}</span>}
        </span>
        </>}
        {hasNew && <span className="size-1.5 rounded-full bg-activity shrink-0" aria-label={tr("未读")}/>}
      </button>
      <button type="button" aria-label={(favorite ? tr("取消置顶 ") : tr("置顶 ")) + entry.title} aria-pressed={favorite}
        title={favorite ? tr("取消置顶聊天") : tr("置顶聊天")}
        className={'rounded-md cursor-pointer p-1 mr-0.5 hover:bg-hover ' +
          (favorite ? 'text-ink-secondary' : compact ? 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100' : 'text-ink-muted')}
        onClick={() => pin(entry)}><Pin size={13} fill={favorite?'currentColor':'none'}/></button>
    </div>;
  }

  const urgent = shell ? sorted.filter(e=>e.live || e.urgent) : [];
  const pinned = new Set(prefs.pinned);
  const priority = sorted.filter(e => pinned.has(e.key));
  const required = new Set([...priority, entries[0], ...(selected ? [selected] : [])]);
  // Never trim an explicit pin, the current lead or the active conversation.
  const limit = Math.max(shell ? 8 : 5, required.size);
  const liveOrder = [...new Set([...required, ...urgent, ...sorted])].slice(0,limit);
  // Preserve the position of each hit target until the pointer leaves the list.
  const [held,hold]=useState<string[]>([]);
  const quick=held.length && held.includes(current)
    ? [...new Set([...priority, ...held.map(k=>entries.find(e=>e.key===k)).filter((e):e is Entry=>!!e), ...liveOrder])].slice(0,limit)
    : liveOrder;
  const snapshot=JSON.stringify(quick.map(e=>({key:e.key,title:e.title,member:e.member,kind:e.page,
    live:e.live,status:e.status,unread:unread(e,prefs,current),favorite:prefs.pinned.includes(e.key)})));
  const cache=shell?.cache;
  const hasPrevious=!!previous;
  useEffect(()=>{
    cache?.(JSON.parse(snapshot),{total:entries.length,unread:unreadCount,hasPrevious});
  },[snapshot,cache,entries.length,unreadCount,hasPrevious]);
  if (shell) return <>
    {notice && current===notice.at && <div role="status" data-return-notice=""
      className="app-no-drag flex items-center justify-between gap-2 mx-3 mt-1 rounded-lg bg-hover pl-3 pr-1 py-1 text-xs text-ink-secondary">
      <span>{notice.text}</span>
      <button type="button" className="shrink-0 p-1.5 hover:text-ink" onClick={()=>notify(undefined)} aria-label={tr('收起本次提醒')}><X size={14}/></button>
    </div>}
    {ready && shell.globalSearch && <ResumeCard {...{entries,prefs,current,workspace,state,work,choose}}/>}
    {dock && createPortal(<div data-session-dock="" data-session-switcher=""
      onPointerEnter={()=>hold(liveOrder.map(e=>e.key))} onPointerLeave={()=>hold([])} className="app-no-drag pl-2 py-1 text-xs">
      {quick.map(e=>row(e,true))}
    </div>,dock)}
    {creating && shell.config && pickerActions ? <MemberPicker key={current} config={shell.config} topics={state} work={work}
      initial={initial} actions={pickerActions} close={()=>create(false)}
      lead={fresh=>{if(fresh)start('lead');else {create(false);choose(entries[0]);}}}
      go={(page,id)=>{create(false);open({...entries[0],key:page+':'+id,id,page});}}/>
      : creating && <Panel title={tr("新建会话")} close={()=>create(false)}>
      <div className="space-y-1.5">
        {(['lead','work','consult'] as const).map(page=>{
          const disabled=page==='lead' ? !lead?.current?.canCreate || lead.current.busy : page==='work' && !hasWork;
          return <button key={page} disabled={disabled} type="button" onClick={()=>start(page)}
            className="block w-full text-left rounded-xl p-3 cursor-pointer hover:bg-hover disabled:opacity-50 disabled:cursor-default">
            <strong>{{lead:tr("主线"),work:tr("工作"),consult:tr("咨询")}[page]}</strong>
            <p className="text-xs mt-1 text-ink-secondary">{page==='lead' ? disabled ?
              tr("请先完成当前主线任务，或直接使用空白主线。") : tr("与负责人讨论目标、规划和协调任务。") :
              page==='work' ? hasWork ? tr("选一位成员持续修改副本，审阅后再采纳。") : tr("当前无法使用工作会话。") :
              tr("只读咨询一位成员，独立于原任务。")}</p>
          </button>;
        })}
      </div>
    </Panel>}
    {dialog && <SessionSearch leadId={workspace.conversationId} close={()=>show(false)}
      historyOnly={historyOnly} active={current} open={r=>choose(r.entry,r.history)} pin={pin} pinned={prefs.pinned}
      items={query=>localMatches(sorted,workspace.conversationId,state,work,query)}/>}
  </>;
  const results = dialog ? sorted.filter(e => [kinds[e.page].label,e.member,e.title,e.status].join(' ').toLowerCase().includes(query.trim().toLowerCase())) : [];
  return <>
    <Button size="sm" variant="ghost" data-session-switcher="" aria-label={tr("切换会话")} title={tr("切换会话  ⌘ / Ctrl + K")} onClick={()=>list()} className="shrink-0">
      <ListFilter size={14}/>{tr("切换")}{unreadCount > 0 && <span className="text-activity">{unreadCount}</span>}
    </Button>
    <Button size="sm" className="shrink-0 !px-1.5" variant="ghost" aria-label={tr("上次会话")}
      title={tr("上次会话  ⌘ / Ctrl + Shift + K") + (previous ? ' · ' + previous.title : '')}
      disabled={!previous} onClick={()=>previous && choose(previous)}><History size={14}/></Button>
    {dock && createPortal(<div data-session-dock="" className="app-no-drag w-full min-w-0 text-xs py-1"
      onClick={e=>e.stopPropagation()}>
      <div className="flex items-center gap-1">
        <button type="button" className="flex flex-1 items-center gap-1 cursor-pointer rounded-md py-1 px-1 text-ink-muted hover:text-ink"
          aria-expanded={!prefs.collapsed} aria-label={tr("项目会话")} onClick={()=>save({...prefs,collapsed:!prefs.collapsed})}>
          {prefs.collapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}{tr("会话")}
          {!!unreadCount && <span className="text-activity">{unreadCount}{tr(" 未读")}</span>}
        </button>
        <button type="button" className="px-1 py-1 rounded-md hover:bg-hover cursor-pointer text-ink-secondary"
          onClick={()=>list()} aria-label={tr("全部项目会话")}>{tr("全部 ")}{entries.length}</button>
      </div>
      {!prefs.collapsed && quick.map(e => row(e,true))}
    </div>,dock)}
    {dialog && <Panel title={tr("切换项目会话")} close={()=>show(false)}>
      <label className="rounded-xl border border-line px-3 py-2 flex gap-2 items-center focus-within:border-line-strong">
        <Search size={14} className="text-ink-muted"/>
        <input type="search" autoFocus aria-label={tr("搜索项目会话")} placeholder={tr("搜索成员、会话标题或状态")}
          className="min-w-0 flex-1 outline-none" value={query} onChange={e=>search(e.target.value)}
          onKeyDown={e=>{ if (e.key==='Enter' && !e.nativeEvent.isComposing && results[0]) choose(results[0]); }}/>
      </label>
      <div className="max-h-[52vh] min-h-0 overflow-auto space-y-1">
        {results.map(e=>row(e,false))}
        {!results.length && <p className="text-ink-muted py-3">{tr("没有匹配的会话")}</p>}
      </div>
      <p className="text-xs text-ink-muted">{tr("置顶聊天优先显示 · ⌘ / Ctrl + Shift + K 回到上次会话")}</p>
    </Panel>}
  </>;
}
