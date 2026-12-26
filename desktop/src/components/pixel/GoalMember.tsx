import type { AgentId } from '../../shared/types';
import type { GoalProgress } from '../../shared/goals';
import type { CoordinatedTask } from '../../shared/coordination';
import { AgentSprite } from './AgentSprite';
import { shouldShowMascot, useMascotMode, type MascotVisualState } from './registry';

export function GoalMember({agent,state,phase}:{agent:AgentId;state:GoalProgress['state'];phase?:CoordinatedTask['phase']}) {
  const mode=useMascotMode();
  if (!shouldShowMascot(mode,['running','waiting','pausing'].includes(state))) return null;
  const pose:MascotVisualState=state==='failed'||state==='interrupted'?'error':
    state==='review'?'done':state==='stopped'?'idle':
    state!=='running'?'thinking':phase==='running'?'working':phase==='checking'?'merging':'thinking';
  return <span aria-hidden="true" className="shrink-0">
    <AgentSprite agent={agent} state={pose} size={40}/>
  </span>;
}
