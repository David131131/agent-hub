import { tr } from '../i18n/index.js';
import { agentMeta, isProvider, supportsRole, type AgentId, type AgentSnapshot } from '../shared/types';
import { AgentDot } from './ui/Icons';

export interface ProjectTeam {
  enabledAgents: [AgentId, ...AgentId[]];
  lead: AgentId;
}

export interface TeamChoice {
  source: 'verified' | 'custom';
  members: AgentId[];
  lead?: AgentId;
}

export function projectMembers(statuses: AgentSnapshot[], verifiedAgent?: AgentId) {
  const members = statuses.filter(({ id, installed, auth, disabled }) =>
    isProvider(id) && !disabled && installed && (auth === 'ok' || (auth === 'unknown' && id === verifiedAgent)),
  ).map(({ id }) => id);
  const verified = verifiedAgent && members.includes(verifiedAgent) ? verifiedAgent : undefined;
  return { members, verified };
}

export function selectedTeam(choice: TeamChoice | undefined, options: ReturnType<typeof projectMembers>): ProjectTeam | undefined {
  if (!choice?.lead || !choice.members.includes(choice.lead) || !supportsRole(choice.lead, 'lead')) return;
  if (choice.source === 'verified' && choice.lead !== options.verified) return;
  if (!choice.members.every(id => options.members.includes(id))) return;
  const [first, ...others] = choice.members;
  if (!first) return;
  return { enabledAgents: [first, ...others], lead: choice.lead };
}

interface ProjectTeamChoiceProps {
  options: ReturnType<typeof projectMembers>;
  choice?: TeamChoice;
  onChange: (choice?: TeamChoice) => void;
  onManageAgents?: () => void;
}

export function ProjectTeamChoice({ options, choice, onChange, onManageAgents }: ProjectTeamChoiceProps) {
  const { members, verified } = options;
  const leads = members.filter(id => supportsRole(id,'lead'));
  const onlyLead = !verified && leads.length === 1 ? leads[0] : undefined;
  const custom = choice?.source === 'custom';
  const selected = custom ? choice.members : [];
  const toggle = (id: AgentId) => {
    const next = selected.includes(id) ? selected.filter(member => member !== id) : [...selected, id];
    const lead = choice?.lead && next.includes(choice.lead) ? choice.lead : next.find(member => supportsRole(member, 'lead'));
    onChange({ source: 'custom', members: next, lead });
  };
  const optionStyle = 'flex items-center gap-1.5 cursor-pointer';
  const unavailable = choice?.members.length && !selectedTeam(choice, options);
  return (
    <fieldset className="min-w-0 space-y-2 text-xs text-ink-secondary">
      <legend className="mb-1.5 font-medium text-ink">{tr("项目团队")}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {verified && supportsRole(verified,'lead') && (
          <label className={optionStyle}>
            <input type="radio" name="team" value="verified" className="accent-current"
              checked={choice?.source === 'verified' && choice.lead === verified}
              onChange={() => onChange({ source: 'verified', members: [verified], lead: verified })} />
            {tr("用刚验证的成员创建项目")}
            <AgentDot agent={verified} size="xs" />
            <b>{agentMeta(verified).shortName}</b>
          </label>
        )}
        <label className={optionStyle}>
          <input type="radio" name="team" value="custom" className="accent-current" checked={custom}
            onChange={() => onChange({ source: 'custom', members: [] })} />
          {tr("自选团队")}
        </label>
        <label className={optionStyle}>
          <input type="radio" name="team" value="later" className="accent-current" checked={!choice} onChange={() => onChange()} />
          {tr("稍后设置")}
        </label>
      </div>
      {!choice && onlyLead && (
        <button type="button" className="flex items-center gap-1.5 hover:underline cursor-pointer"
          onClick={()=>onChange({source:'custom', members:[onlyLead], lead:onlyLead})}>
          <AgentDot agent={onlyLead} size="xs"/>{tr(" 选择 ")}{agentMeta(onlyLead).shortName}{tr(" 担任本项目负责人")}
        </button>
      )}
      {!choice && !verified && !leads.length && (
        <p>{tr("暂时没有可用负责人。可以先创建项目，连接并选好负责人后再发送任务。")}</p>
      )}
      {custom && (
        <div className="space-y-2 p-3 rounded-xl bg-hover">
          <div className="flex items-center justify-between gap-2">
            <span>{members.length ? tr("勾选要加入的成员") : tr("暂无已连接的成员，可先创建项目。")}</span>
            {onManageAgents && (
              <button type="button" className="text-ink font-medium hover:underline cursor-pointer" onClick={onManageAgents}>
                {tr("添加成员")}
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[...new Set([...members, ...selected])].map(id => (
              <label key={id} className={optionStyle}>
                <input type="checkbox" className="accent-current" value={id} checked={selected.includes(id)} onChange={() => toggle(id)} />
                <AgentDot agent={id} size="xs" />
                {agentMeta(id).shortName}
                {!members.includes(id) ? tr("（已断开）") : !supportsRole(id, 'worker') ? tr(" · 只读") : ''}
              </label>
            ))}
          </div>
          {selected.length > 0 && (
            <label className="flex gap-2 items-center">
              {tr("项目负责人")}
              <select className="rounded-lg border border-line bg-surface px-2 h-7" value={choice.lead}
                onChange={e => onChange({ ...choice, lead: e.target.value as AgentId })}>
                {selected.filter(id => supportsRole(id, 'lead')).map(id => (
                  <option key={id} value={id}>{agentMeta(id).shortName}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {!!unavailable && <p role="alert" className="text-warn">{tr("成员状态已变化，请重新选择团队。")}</p>}
      {choice?.members.some(id => agentMeta(id).connection === 'api') && (
        <p className="text-warn">{tr("所选 API 成员在接收任务时可能产生费用。创建项目不会发起调用。")}</p>
      )}
    </fieldset>
  );
}
