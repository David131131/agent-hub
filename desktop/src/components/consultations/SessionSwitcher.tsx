import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BriefcaseBusiness, ChevronDown, ChevronRight, History, ListFilter, MessageCircle, Search, Star, Users } from 'lucide-react';
import type { ConsultationState } from '../../shared/consultations';
import type { WorkspaceState } from '../../shared/types';
import type { WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { directory, ordered, preferences, restore, unread, visit, type Entry, type Preferences } from './sessions';

type Props = {
  dock?: HTMLElement | null; workspace: WorkspaceState; state: ConsultationState; work?: WorkState;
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

export function SessionSwitcher({dock, workspace, state, work, current, ready, intent, open}: Props) {
  const key = 'agent-hub:workspace:1:' + state.projectKey;
  const [prefs, set] = useState(() => load(key));
  const initialized = useRef(false);
  const [dialog, show] = useState(false);
  const [query, search] = useState('');
  // Streaming text and unrelated task events don't change the session list.
  const last = workspace.messages.at(-1);
  const entries = useMemo(() => directory(workspace,state,work), [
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
    if (first && !intent.current) {
      const saved = restore(prefs,entries,workspace.conversationId,work?.projectKey);
      if (saved && saved.key !== current) {
        open(saved);
        return;
      }
    }
    save(visit(prefs, entries, current, workspace.conversationId, work?.projectKey, first && !prefs.conversation));
  }, [ready, entries, current]);

  function choose(entry: Entry) {
    show(false);
    open(entry);
  }
  function list() { search(''); show(true); }
  function pin(item: Entry) {
    const pinned = prefs.pinned.includes(item.key)
      ? prefs.pinned.filter(k => k !== item.key) : [...prefs.pinned,item.key];
    save({...prefs, pinned});
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!event.shiftKey) list();
      else if (previous) choose(previous);
    };
    window.addEventListener('keydown',shortcut);
    return () => window.removeEventListener('keydown',shortcut);
  }, [previous, open]);

  function row(entry: Entry, compact: boolean) {
    const { label, icon: Icon } = kinds[entry.page];
    const active = current === entry.key;
    const favorite = prefs.pinned.includes(entry.key);
    const hasNew = unread(entry,prefs,current);
    const title = [label, entry.member, entry.title, entry.status].filter(Boolean).join(' · ');
    return <div key={entry.key} className={'group flex min-w-0 items-center rounded-lg ' + (active ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover')}>
      <button type="button" className="flex flex-1 min-w-0 gap-1.5 items-center cursor-pointer px-1.5 py-1.5 rounded-lg text-left"
        aria-label={'切换到' + label + ' · ' + entry.title + (hasNew ? '，未读' : '')}
        aria-current={active ? 'true' : undefined} title={title} onClick={()=>choose(entry)}>
        <Icon size={13} className={'shrink-0 ' + (entry.live ? 'text-activity' : '')}/>
        <span className="min-w-0 flex-1">
          <span className="truncate block font-medium">{entry.title}</span>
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

  const quick = [...new Set([entries[0], ...(selected ? [selected] : []), ...sorted])].slice(0,5);
  const results = dialog ? sorted.filter(e => [kinds[e.page].label,e.member,e.title,e.status].join(' ').toLowerCase().includes(query.trim().toLowerCase())) : [];
  return <>
    <Button size="sm" variant="ghost" data-session-switcher="" aria-label="切换会话" title="切换会话  ⌘ / Ctrl + K" onClick={list} className="shrink-0">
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
          onClick={list} aria-label="全部项目会话">全部 {entries.length}</button>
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
