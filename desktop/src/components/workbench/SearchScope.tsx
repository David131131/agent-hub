import { useRef, useEffect, useState } from 'react';
import { Activity, FolderPlus, MessageSquarePlus, Settings, Users, ArrowUpRight } from 'lucide-react';
import { tr } from '../../i18n/index.js';
import type { GlobalSearch } from '../../shared/workspaceSearch';
import { Panel } from '../deliverables/Panel';
import { GlobalResults } from './GlobalSearch';
import { nextCursor } from './searchModel';

export type Scope = 'local'|'all'|'actions';
type Command = Parameters<GlobalSearch['action']>[0];

export function SearchScope({scope, select, project = true, disabled}: {
  scope: Scope; select: (next:Scope)=>void; project?: boolean; disabled?: boolean;
}) {
  const tabs: [Scope,string][] = [
    ['local', tr("当前项目")], ['all', tr("所有项目")], ['actions', tr("快捷操作")],
  ];
  return <div className="flex gap-1 bg-hover rounded-xl p-1 text-xs" role="group" aria-label={tr("搜索范围")}>
    {tabs.map(([key,text])=>key==='local' && !project ? null :
      <button key={key} type="button" aria-pressed={key===scope} disabled={disabled} onClick={()=>select(key)}
        className={'flex-1 rounded-lg cursor-pointer py-1.5 '+(key===scope?'text-ink bg-surface shadow-xs font-medium':'text-ink-secondary hover:text-ink')}>
        {text}
      </button>)}
  </div>;
}

export function QuickActions({api, close, project=true}: {api:GlobalSearch; close:()=>void; project?:boolean}) {
  const actions: [Command,string,typeof Users][] = [
    ['newSession',tr("新建会话"),MessageSquarePlus], ['newProject',tr("新建项目"),FolderPlus],
    ['team',tr("项目团队"),Users], ['usage',tr("用量中心"),Activity], ['settings',tr("设置"),Settings],
  ];
  const choices = actions.filter(([id])=>project || id==='newProject' || id==='settings');
  const list=useRef<HTMLDivElement>(null);
  const [error,fail]=useState('');
  useEffect(()=>{list.current?.querySelector('button')?.focus();},[]);
  const run=(id:Command)=>{
    try {
      api.action(id);
      close();
    } catch (e) {
      fail(e instanceof Error && e.message || tr("暂时无法打开，请重试。"));
    }
  };
  return <div ref={list} className="space-y-1" onKeyDown={e=>{
    if (e.nativeEvent.isComposing || !['ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const buttons=Array.from(e.currentTarget.querySelectorAll('button'));
    buttons[nextCursor(buttons.indexOf(e.target as HTMLButtonElement),e.key,buttons.length)]?.focus();
  }}>
    {choices.map(([id,label,Icon])=><button key={id} type="button" onClick={()=>run(id)}
      className="w-full rounded-xl p-3 flex items-center gap-3 cursor-pointer text-ink-secondary hover:bg-hover focus:bg-active focus:text-ink">
      <Icon size={16}/>{label}<ArrowUpRight className="ml-auto text-ink-muted" size={14}/>
    </button>)}
    {error && <p role="alert" className="text-xs text-err break-words">{error}</p>}
  </div>;
}

export function SearchWithoutProject({api,close}:{api:GlobalSearch;close:()=>void}) {
  const [scope,select]=useState<Scope>('all');
  const [query,search]=useState('');
  const [opening,setOpening]=useState(false);
  return <Panel title={tr("搜索会话")} close={close}>
    <SearchScope scope={scope} select={select} project={false} disabled={opening}/>
    {scope==='actions' ? <QuickActions api={api} close={close} project={false}/> :
      <GlobalResults api={api} query={query} search={search} close={close} opening={opening} setOpening={setOpening}/>}
  </Panel>;
}
