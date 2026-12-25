import { useState } from 'react';
import { ChevronDown, ChevronRight, Inbox, X } from 'lucide-react';
import { tr } from '../../i18n/index';
import type { WorkspaceState } from '../../shared/types';
import type { WorkState } from '../../shared/workSessions';
import type { ConsultationState } from '../../shared/consultations';
import { type Entry, type Preferences } from './sessions';

import { attentionRows } from './followUps';

export function ResumeCard({entries,prefs,current,workspace,state,work,choose}:{
  entries:Entry[];prefs:Preferences;current:string;workspace:WorkspaceState;
  state:ConsultationState;work?:WorkState;choose:(e:Entry)=>void;
}) {
  const key='agent-hub:resume:'+state.projectKey;
  const [expanded,toggle]=useState(false);
  const [hidden,hide]=useState<string[]>(()=>{
    try{const old=JSON.parse(localStorage.getItem(key)??'[]');return Array.isArray(old)?old:[];}catch{return [];}
  });
  const rows=attentionRows(entries,prefs,current,workspace,state,work).filter(r=>!hidden.includes(r.receipt));
  if(!rows.length)return null;
  function dismiss(){
    const value=[...hidden,...rows.map(r=>r.receipt)].slice(-100);
    hide(value); toggle(false);
    try{localStorage.setItem(key,JSON.stringify(value));}catch{/* In-memory dismissal still works. */}
  }
  return <section data-resume-card="" className="app-no-drag mx-3 my-1 rounded-lg bg-hover text-xs text-ink-secondary shrink-0">
    <div className="flex gap-2 items-center px-2">
      <button className="h-8 flex gap-2 items-center min-w-0 flex-1 text-left cursor-pointer" type="button"
        aria-expanded={expanded} onClick={()=>toggle(v=>!v)}>
        <Inbox size={14} className="shrink-0"/>
        <strong className="shrink-0 text-ink">{tr("待跟进 {0}",rows.length)}</strong>
        <span className="truncate">{rows[0].entry.member} · {rows[0].hint}</span>
        <ChevronDown size={13} className={'shrink-0 ml-auto '+(expanded?'rotate-180':'')}/>
      </button>
      <button type="button" aria-label={tr("收起本次提醒")} title={tr("收起本次提醒")} onClick={dismiss}
        className="p-1 cursor-pointer hover:text-ink"><X size={13}/></button>
    </div>
    {expanded&&<div className="max-h-[23vh] overflow-auto pb-1 px-1">
      {rows.map(({entry,receipt,hint,detail})=><button key={receipt} type="button"
        className="w-full text-left cursor-pointer flex gap-2 items-center hover:bg-active rounded-md px-2 h-8"
        onClick={()=>{toggle(false);choose(entry);}}>
        <span className="truncate flex-1 text-ink">{entry.member} · {entry.title}</span>
        <span className="shrink-0">{detail}</span><span className="shrink-0">{hint}</span><ChevronRight size={12}/>
      </button>)}
    </div>}
  </section>;
}
