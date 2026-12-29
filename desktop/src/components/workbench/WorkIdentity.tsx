import { tr } from '../../i18n/index.js';
import { agentDisplay } from '../../shared/routing';
import { providerId } from '../../shared/types';
import type { WorkSession } from '../../shared/workSessions';
import { AgentDot } from '../ui/Icons';
import { continuityName, modelLabel as capability } from '../workSessions/model';
import { useWorkbench } from './index';
import { modelLabel } from './MemberModel';
import { workIdentity } from './identity';

export function WorkIdentity({session,currentMember}:{session:WorkSession;currentMember:boolean}) {
  const { member } = session;
  const { config } = useWorkbench() ?? {};
  const { state, color, version, source } = workIdentity(session,currentMember);
  const provider = providerId(member.id);
  const alias = provider !== member.id;
  const name = agentDisplay(member.id).shortName;
  const currentModel = currentMember ? modelLabel(config, member.id) : '';
  const continuity = session.rounds.at(-1)?.continuity;
  const description = [member.label, currentModel && tr("项目配置 · ")+currentModel, capability(member),
    continuity && continuityName[continuity], member.note, session.blocked && tr(session.blocked), version]
    .filter(Boolean).join('\n');
  return <div data-work-identity="" title={description}
    className="min-w-0 max-w-[68%] rounded-lg bg-hover px-2 py-0.5 leading-4">
    <div className="flex min-w-0 items-center gap-1.5">
      <AgentDot agent={member.id} size="xs"/>
      <strong className="truncate font-medium">{name}</strong>
      {alias && <span className="shrink-0 text-[10.5px] text-ink-secondary">{agentDisplay(provider).shortName}</span>}
      <span className="hidden min-[1150px]:inline text-[10.5px] text-ink-secondary shrink-0">{member.engine==='native' ? tr("原生") : 'Hub'}</span>
      {currentModel && <span className="min-w-0 truncate text-ink-secondary text-[10.5px]">{currentModel}</span>}
      <span className="shrink-0 text-[10.5px]">{tr("修改副本")}</span>
    </div>
    <div className="flex gap-1.5 text-[10.5px] min-w-0">
      <span className={'truncate font-medium '+color}>{state}</span>
      {source && state !== source && <span className="truncate text-ink-secondary tabular-nums">{source}</span>}
    </div>
  </div>;
}
