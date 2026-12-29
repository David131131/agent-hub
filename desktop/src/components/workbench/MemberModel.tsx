import { language, tr } from '../../i18n/index.js';
import { agentMeta } from '../../shared/routing';
import { DSH_MODELS, EFFORT_LABELS, modelSettings, providerId, type AgentId, type HubConfig } from '../../shared/types';
import { useWorkbench } from './index';

export function modelLabel(config: HubConfig | undefined, agent: AgentId) {
  if (!config?.agents[providerId(agent)]) return '';
  const choice = modelSettings(config.agents, agent);
  const meta = agentMeta(agent);
  let model = choice.model;
  const suffix = model && meta.modelEffortSuffix ? /-(none|low|medium|high|xhigh|max)$/i.exec(model) : null;
  const effort = suffix?.[1].toLowerCase() ?? choice.effort;
  const strength = meta.efforts.find(key => key===effort);
  if (suffix && strength) model = model?.slice(0, suffix.index);
  if (providerId(agent)==='dsh') model=DSH_MODELS.find(option=>option.id===model)?.label ?? model;
  return [model, strength && (language()==='en' ? strength : EFFORT_LABELS[strength])].filter(Boolean).join(' · ');
}

export function MemberModel({agent}:{agent:AgentId}) {
  const label = modelLabel(useWorkbench()?.config, agent);
  return label ? <span className="truncate text-ink-secondary max-w-[16vw]" title={tr("项目配置 · ")+label}>{label}</span> : null;
}
