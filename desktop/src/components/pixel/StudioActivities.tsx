import { useState } from 'react';
import { Activity, ChevronRight } from 'lucide-react';
import { tr } from '../../i18n/index.js';
import { agentMeta } from '../../shared/routing';
import { Panel } from '../deliverables/Panel';
import { ActivityClock } from '../workSessions/ProgressLine';
import type { MemberDesk } from './studioState';

export function StudioActivities({team}:{team: MemberDesk[]}) {
  const [visible,show]=useState(false);
  const rows=team.flatMap(({agent,activities})=>(activities ?? []).map(item=>({agent,item})));
  if (!rows.length && !visible) return null;
  const source={board:tr("看板"),lead:tr("主线"),work:tr("工作会话"),consult:tr("单独讨论")};
  return <>
    <button type="button" aria-haspopup="dialog" aria-label={tr("查看团队动态")}
      className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 font-medium text-ink-secondary hover:bg-hover cursor-pointer"
      onClick={()=>show(true)}>
      <Activity size={13}/>{tr("动态")}<span className="tabular-nums">{rows.length}</span>
    </button>
    {visible && <Panel title={tr("团队动态")} close={()=>show(false)}>
      <div className="max-h-[65vh] overflow-y-auto space-y-1">
        {!rows.length && <p role="status" className="text-ink-muted">{tr("当前没有进行中的任务或讨论")}</p>}
        {rows.map(({agent,item})=><button type="button" key={JSON.stringify([agent,item.id,item.runId,item.requestId])}
          className="flex items-center gap-2 w-full rounded-xl px-3 py-2.5 text-left hover:bg-hover cursor-pointer"
          onClick={()=>{show(false);item.open();}}>
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap gap-x-2 gap-y-0.5 items-center text-xs">
              <span className="font-medium truncate" title={agentMeta(agent).name}>{agentMeta(agent).name}</span>
              <span className="text-ink-muted shrink-0">{source[item.source]}</span>
              <span className={'ml-auto min-w-0 [overflow-wrap:anywhere] '+(item.interrupted?'text-err':item.waiting?'text-warn':'text-ink-secondary')}>{item.label}</span>
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-ink" title={item.title}>{item.title}</span>
              {item.runId && <code className="shrink-0 text-[10px] text-ink-muted" title={item.runId}>{item.runId.slice(-8)}</code>}
            </span>
            {item.detail && item.detail!==item.title &&
              <span className="block truncate text-xs text-ink-muted" title={item.detail}>{item.detail}</span>}
            {item.round && <span className="block text-xs"><ActivityClock round={item.round}/></span>}
          </span>
          <ChevronRight className="text-ink-muted shrink-0" size={14}/>
        </button>)}
      </div>
    </Panel>}
  </>;
}
