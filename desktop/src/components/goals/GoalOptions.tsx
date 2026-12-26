import { tr } from '../../i18n';
import type { CoordinationChoice, CoordinationSetup } from '../../shared/coordination';
import type { WorkMember } from '../../shared/workSessions';
import type { GoalPolicy } from '../../shared/goals';
import { enableGoal, modeName, scope } from './policy';

function policyText(policy:GoalPolicy, fixedOwner=false) {
  if (!fixedOwner) return scope(policy.mode);
  return {
    confirm:tr("进入下一阶段或修复前确认。"),
    smart:tr("按上限自动推进和修复。检查不完整时等你确认。"),
    auto:tr("按上限自动推进和修复。未配置或跳过检查时仍需人工验证。"),
  }[policy.mode];
}

export function ScopeSummary({policy,members,fixedOwner}:{policy:GoalPolicy;members:WorkMember[];fixedOwner?:boolean}) {
  const allowed=policy.backups.map(id=>members.find(m=>m.id===id)?.label || id);
  return <div className="space-y-1 text-xs leading-relaxed text-ink-secondary">
    <p><strong>{modeName(policy.mode)}</strong> · {policyText(policy,fixedOwner)}</p>
    <p>{tr("最多修复 {0} 次 · 调整 {1} 次 · 交接 {2} 次",policy.repairs,policy.adjustments,policy.handoffs)}</p>
    <p>{policy.handoffs ? tr("仅可交给 {0}",allowed.join(' / ')) : tr("不允许交接给其他成员")}</p>
    <p>{tr("这些操作共用调用上限与时限。Token 是提醒值，未上报的消耗无法计入。")}</p>
  </div>;
}

interface Props {
  setup:CoordinationSetup;
  choice:CoordinationChoice;
  fixed:boolean;
  disabled:boolean;
  change:(next:CoordinationChoice)=>void;
  disable:()=>void;
}

export function GoalOptions({setup,choice,fixed,disabled,change,disable}:Props) {
  const p=choice.autonomy;
  const fixedOwner=choice.strategy==='continue';
  function patch(values:Partial<GoalPolicy>) {
    if (p) change({...choice,autonomy:{...p,...values}});
  }
  function limit(key:'repairs'|'adjustments'|'handoffs',label:string,max:number) {
    return <label className="flex flex-wrap items-center gap-1">{label}
      <select className="bg-canvas rounded-md border border-line text-ink px-1.5 py-1" value={p?.[key]}
        aria-label={label} onChange={e=>{
          const value=Number(e.target.value);
          patch({[key]:value,...(key==='handoffs' && !value ? { backups:[] } : {})});
        }}>{Array.from({length:max+1},(_,i)=><option key={i} value={i}>{i}</option>)}</select>
    </label>;
  }
  return <fieldset disabled={disabled} className="mx-4 mt-2 min-w-0 space-y-2" data-goal-options="">
    {!fixedOwner && <div className="flex items-center gap-2 flex-wrap">
      <label className="flex items-center gap-1.5 font-medium cursor-pointer">
        <input type="checkbox" checked={!!p} disabled={fixed} onChange={e=>e.target.checked?change(enableGoal(choice)):disable()}/>
        {tr("持续开发")}
      </label>
      <span className="text-ink-secondary">{fixed ? tr("多阶段计划按顺序推进") :
        p ? tr("按阶段推进一个候选版本") : tr("开启后可设置推进方式和上限")}</span>
    </div>}
    {p && <div className="bg-canvas rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("自主程度")}>
        {(['confirm','smart','auto'] as const).map(mode=><button type="button" aria-pressed={mode===p.mode}
          key={mode} className={'cursor-pointer border px-2.5 py-1 rounded-lg '+(mode===p.mode?
            'border-line-strong bg-surface font-semibold text-ink':'border-transparent hover:bg-hover text-ink-secondary')}
          onClick={()=>patch({mode})}>{modeName(mode)}</button>)}
      </div>
      <p className="text-ink-secondary">{policyText(p,fixedOwner)}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {limit('repairs',tr("修复上限"),2)}
        {limit('adjustments',tr("调整上限"),3)}
        {!fixedOwner && limit('handoffs',tr("交接上限"),1)}
      </div>
      {!fixedOwner && p.handoffs>0 && <fieldset className="space-y-1 min-w-0">
        <legend className="text-ink-secondary">{tr("可接手的成员 · 最多 3 位")}</legend>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {setup.members.map(m=>{
            const selected=p.backups.includes(m.id);
            return <label key={m.id} className="inline-flex gap-1.5 items-center">
              <input type="checkbox" checked={selected} disabled={!selected && (!!m.blocked||!m.fingerprint||p.backups.length>=3)}
                onChange={e=>patch({backups:e.target.checked?[...p.backups,m.id]:p.backups.filter(id=>id!==m.id)})}/>
              {m.label}{m.blocked && <span className="text-ink-muted">{tr(m.blocked)}</span>}
            </label>;
          })}
          {p.backups.filter(id=>!setup.members.some(m=>m.id===id)).map(id=>
            <button type="button" key={id} className="text-warn underline cursor-pointer"
              onClick={()=>patch({backups:p.backups.filter(x=>x!==id)})}>{tr("移除不可用成员 {0}",id)}</button>)}
        </div>
      </fieldset>}
      {!fixedOwner && <p className="text-ink-muted">{tr("在「调整分工」中设置负责人、调用上限、时长与 Token 提醒。")}</p>}
    </div>}
  </fieldset>;
}
