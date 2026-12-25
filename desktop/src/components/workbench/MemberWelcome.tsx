import { useContext } from 'react';
import { agentMeta } from '../../shared/routing';
import type { AgentId } from '../../shared/types';
import { AgentSprite } from '../pixel/AgentSprite';
import { PixelWelcomeRow } from '../pixel/PixelStage';
import { PageContext, useWorkbench } from './index';

export function MemberWelcome({agents}:{agents:AgentId[]}) {
  const shell=useWorkbench();
  const page=useContext(PageContext);
  if (!shell?.config || !page) return <PixelWelcomeRow agents={agents}/>;
  const lead=shell.config.lead;
  const shown=[...new Set([...(agents.includes(lead)?[lead]:[]),...agents])].slice(0,6);
  return <div aria-label="选择项目成员" className="flex flex-wrap items-center justify-center gap-1.5 mb-3">
    {shown.map(id=><button key={id} type="button" aria-label={'找 '+agentMeta(id).name}
      onClick={()=>shell.request('new',id)} title={agentMeta(id).name}
      className="group flex flex-col items-center gap-1.5 rounded-xl cursor-pointer px-2 py-1 hover:bg-hover">
      <AgentSprite agent={id} size={54} shadow className="motion-safe:transition-transform group-hover:-translate-y-0.5"/>
      <span className="text-[11px] font-medium text-ink-secondary max-w-28 truncate">
        {agentMeta(id).shortName}{id===lead && ' · 负责人'}
      </span>
    </button>)}
    {agents.length>shown.length && <button type="button" onClick={()=>shell.request('new')}
      className="cursor-pointer rounded-lg p-2 text-xs text-ink-secondary hover:bg-hover">全部成员 {agents.length}</button>}
  </div>;
}
