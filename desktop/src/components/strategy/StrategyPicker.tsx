import { CheckCircle2, CircleAlert, ChevronRight } from 'lucide-react';
import { tr } from '../../i18n';
import type { CoordinationSetup, CoordinationChoice, TaskChoice } from '../../shared/coordination';
import type { Plan, AgentId } from '../../shared/types';
import { modelLabel } from '../workSessions/model';
import { assignOwner, description, eligible, minimumCalls, modeLabel, oneOwner, rationale, unavailable, type Mode } from './model';

const skills=()=>new Map([
  ['strategy',tr("任务分析")],['team',tr("团队调度")],['tokens',tr("用量优化")],['continuous',tr("持续开发")],
  ['quality',tr("质量验收")],['recovery',tr("故障恢复")],['memory',tr("项目记忆")],['communication',tr("用户沟通")],
  ['artifact-handoff',tr("成果交接")],['verification-planner',tr("验收规划")],
  ['efficient-validation',tr("批量验收")],['targeted-repair',tr("定向修复")],
  ['verification-ownership',tr("验收分工")],
  ['validation-scope',tr("验收范围")],
  ['progress-detection',tr("进展判断")],
  ['context-efficiency',tr("材料精简")],
  ['native-validation',tr("原生自测")],
]);
const modes:Mode[]=['solo','continue','review','parallel','manual'];
const field="border border-line bg-surface rounded-lg min-w-0 flex-1 max-w-full px-2 py-1.5 text-ink";
interface Props {
  setup:CoordinationSetup;
  plan:Plan;
  choice:CoordinationChoice;
  disabled:boolean;
  issue?:string;
  muted?:boolean;
  select:(mode:Mode)=>void;
  change:(choice:CoordinationChoice)=>void;
}

export function StrategyPicker({setup,plan,choice,disabled,issue,muted,select,change}:Props) {
  const advice=setup.strategy;
  if (!advice) return null;
  const mode=choice.strategy??'manual';
  const active=setup.members.find(m=>m.id===choice.tasks[0]?.member);
  const suggested=unavailable(setup,plan,advice.recommended);
  const dictionary=skills();
  const blocked=!!issue || !!muted;
  return <fieldset disabled={disabled} data-strategy="" className="mx-4 mt-2 min-w-0 space-y-2 rounded-xl bg-canvas px-3 py-2.5">
    <p><strong>{tr("Lead 推荐")} · {modeLabel(advice.recommended)}</strong>
      <span className="text-ink-secondary">　{rationale(advice.reason)}</span>
    </p>
    {suggested && <p className="text-warn">{suggested}</p>}
    <div className="grid gap-x-3 gap-y-1.5" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 16rem),1fr))'}}>
      <label className="min-w-0 flex items-center gap-2"><span className="shrink-0">{tr("执行策略")}</span>
        <select aria-label={tr("执行策略")} className={field} value={mode} onChange={e=>select(e.target.value as Mode)}>
          {modes.map(s=>{
            const reason=unavailable(setup,plan,s);
            return <option key={s} value={s} disabled={!!reason}>{modeLabel(s)}{reason && ' · '+reason}</option>;
          })}
        </select>
      </label>
      {oneOwner(choice.strategy) && <label className="min-w-0 flex items-center gap-2">
        <span className="shrink-0">{tr("开发成员")}</span>
        <select aria-label={tr("开发成员")} className={field} value={active?.id??''}
          onChange={e=>change(assignOwner(choice,e.target.value as AgentId))}>
          {!active && <option disabled value="">{tr("请重新选择负责人")}</option>}
          {setup.members.map(m=><option key={m.id} value={m.id} disabled={!eligible(m,mode)}>
            {m.label} · {m.id}{m.blocked?' · '+tr(m.blocked):!eligible(m,mode)?' · '+tr("无法原生续接"):''}
          </option>)}
        </select>
      </label>}
    </div>
    <p className="text-ink-secondary">{description(mode)}</p>
    <details className="text-ink-secondary">
      <summary className="cursor-pointer">
        {blocked ? <CircleAlert size={13} className="inline text-warn mr-1"/>:<CheckCircle2 size={13} className="inline mr-1"/>}
        {blocked ? tr("预核需处理") : tr("分工预核通过")} · {minimumCalls(choice)===1 ? tr("至少 1 次调用") : tr("至少 {0} 次调用",minimumCalls(choice))}
        {oneOwner(choice.strategy) && active && ' · '+modelLabel(active)}
      </summary>
      <div className="pt-1.5 space-y-1">
        <p>{tr("预核只检查当前计划和可用成员，执行仍需授权。")}</p>
        {[...new Set(choice.tasks.map(t=>t.member))].map(id=>{
          const m=setup.members.find(row=>row.id===id);
          return m && <p key={id}>{m.label} · {modelLabel(m)}{m.liveInput && ' · '+tr("可申请实时补充")}</p>;
        })}
        <p>{tr("已加载技能")} · {advice.skills.length ?
          advice.skills.map(id=>dictionary.get(id)??id).join(' / ') : tr("无")}</p>
        {issue && <p className="text-warn">{tr(issue)}</p>}
      </div>
    </details>
  </fieldset>;
}

export function strategySession(choice:CoordinationChoice,index:number) {
  if (!index) return;
  if (choice.strategy==='continue') return tr("沿用第一阶段的工作会话，从上一阶段的候选版本继续。");
  if (oneOwner(choice.strategy)) return tr("同一次开发请求");
}

export function StrategyTask({task,index,acceptance,session,children}:{
  task:TaskChoice;index:number;acceptance?:string;session:string;children:React.ReactNode;
}) {
  return <details className="py-2 group">
    <summary className="list-none cursor-pointer">
      <span className="flex gap-2 items-center">
        <span className="rounded-md bg-hover px-1.5 text-ink-secondary">{index+1}</span>
        <strong className="text-[13px] flex-1 min-w-0">{task.title || tr("待填写标题")}</strong>
        {task.liveInput && <span className="text-ink-secondary">{tr(" · 申请实时补充")}</span>}
        <ChevronRight size={13} className="text-ink-muted shrink-0 group-open:rotate-90"/>
      </span>
      <span className="block pl-6 text-ink-secondary whitespace-pre-wrap">{tr("验收")} · {acceptance || tr("原计划未列出验收条件")}</span>
    </summary>
    <div className="p-2.5 mt-1 rounded-lg bg-canvas text-ink-secondary space-y-1">
      <p>{session}</p>
      {children}
    </div>
  </details>;
}

export function StrategyScope({choice,setup}:{choice:CoordinationChoice;setup:CoordinationSetup}) {
  if (!choice.strategy || !setup.strategy) return null;
  return <div className="space-y-1 text-ink-secondary">
    <p>{description(choice.strategy)}</p>
    {choice.strategy===setup.strategy.recommended && <p>{rationale(setup.strategy.reason)}</p>}
  </div>;
}
