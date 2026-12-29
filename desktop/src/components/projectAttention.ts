import { useEffect, useRef, useState } from 'react';
import { tr } from '../i18n/index.js';
import type { HubClient } from '../shared/client.js';
import type { ProjectEntry, WorkspaceState } from '../shared/types.js';
import type { GlobalSearch, WorkspaceHit } from '../shared/workspaceSearch.js';
import { preferred, priority } from './assistance/displayState.js';

export function attentionText(hit:WorkspaceHit) {
  switch(hit.attention?.type) {
    case 'review': return tr('审阅改动');
    case 'failed-check': return tr('查看失败原因');
    case 'plan': return tr('确认计划');
    case 'interrupted': return tr('查看中断记录');
    default: return tr('需要协助');
  }
}

export function projectAttention(p:ProjectEntry, ws:WorkspaceState|undefined, index:Map<string,WorkspaceHit>) {
  if (!p.projectKey) return;
  const hit=index.get(p.projectKey);
  const card=ws && ws.path===p.path && preferred((ws.requests ?? []).filter(c =>
    priority(c)<2 && (c.repairId || !c.runId || c.runId===ws.runId)));
  // A live request takes priority even before the transcript reaches disk.
  if (card && ws) return {
    kind:'lead', projectKey:p.projectKey,dir:p.path,projectName:p.name,id:ws.conversationId,
    title:card.participants[0]?.title || p.name,updatedAt:card.created,
    status:card.phase==='interrupted'?'interrupted':'waiting',
    attention:{type:'request',requestId:card.id},
  } satisfies WorkspaceHit;
  if (hit?.dir!==p.path) return;
  if (hit.kind==='lead' && ws?.conversationId===hit.id) {
    if (hit.attention?.type==='request' || hit.attention?.type==='waiting') return;
    if (hit.attention?.type==='review' && (ws.runId!==hit.attention.roundId || ws.delivery?.outcome!=='pending')) return;
  }
  return hit;
}

export function useProjectAttention(client:HubClient | undefined, search:Pick<GlobalSearch,'open'> | undefined,
  projects:ProjectEntry[], active:boolean, initiallyEnabled=false) {
  const [enabled,toggle]=useState(initiallyEnabled);
  const [ready,setReady]=useState(false);
  const [index,setIndex]=useState(new Map<string,WorkspaceHit>());
  const [loading,setLoading]=useState(false);
  const [warning,setWarning]=useState('');
  const [opening,setOpening]=useState('');
  const lock=useRef(false);
  const generation=useRef(0);
  const refresh=useRef(()=>{});
  const keys=enabled ? JSON.stringify(projects.map(p=>p.projectKey)) : '';
  useEffect(()=>{
    const id=++generation.current;
    if (!enabled || !active || !client?.workspaceSearch) {
      setReady(false);
      setLoading(false);
      return;
    }
    let timer:number|undefined,reading=false,again=false;
    const current=()=>id===generation.current;
    const load=async()=>{
      if (!current()) return;
      if (reading) { again=true; return; }
      reading=true;
      setLoading(true);
      const rows=new Map<string,WorkspaceHit>();
      let partial=false;
      try {
        for (let offset=0; ; offset+=50) {
          const result=await client.workspaceSearch!({query:'',attention:true,offset});
          if (!current()) return;
          for (const hit of result.rows) if(hit.attention) rows.set(hit.projectKey,hit);
          partial ||= result.incomplete;
          if (offset+result.rows.length >= result.total) break;
          if (!result.rows.length || offset>=450) { partial=true; break; }
        }
        setIndex(rows);
        setWarning(partial ? tr('部分记录暂时无法核对，可刷新后重试。') : '');
      } catch {
        if (current()) setWarning(tr('无法读取待处理项目，请刷新重试。'));
      } finally {
        reading=false;
        if (current()) {
          setLoading(false);
          setReady(true);
          if (again) {again=false;schedule();}
        }
      }
    };
    function schedule(){
      if (!current() || timer!==undefined || document.hidden) return;
      timer=window.setTimeout(()=>{timer=undefined;void load();},750);
    }
    refresh.current=()=>void load();
    const off=[client.onWorkSessions?.(schedule),client.onConsultations?.(schedule),
      client.onWorkspace(({reason,state})=>{if(reason!=='change'||state.activity==='idle') schedule();})];
    document.addEventListener('visibilitychange',schedule);
    void load();
    return ()=>{
      generation.current++;
      if (timer!==undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',schedule);
      off.forEach(fn=>fn?.());
      refresh.current=()=>{};
    };
  },[client,keys,enabled,active]);
  async function open(hit:WorkspaceHit) {
    if (lock.current || !search) return;
    const token=generation.current;
    lock.current=true;
    setOpening(hit.projectKey);
    try { await search.open(hit); }
    catch (error) {
      if (token===generation.current) {
        setWarning(error instanceof Error?error.message:tr('当前任务已变化，请刷新重试。'));
      }
    } finally { lock.current=false;setOpening(''); }
  }
  return {enabled,toggle,index,open,opening,loading,warning,refresh,ready};
}
