import { tr } from '../../i18n/index.js';
import { Plus, Trash2 } from 'lucide-react';
import type { DesktopAction, DesktopCase } from '../../shared/desktopChecks';
import { selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';
import { actions, expectation, goal, needsTarget, needsText, validStep } from './model';

type Props = {
  plan: DesktopCase[];
  change: (plan: DesktopCase[]) => void;
};
const field = 'min-w-0 h-8 rounded-lg px-2 border border-line bg-surface text-ink placeholder:text-ink-muted';
export function Steps({ plan, change }: Props) {
  function update(i: number, step: DesktopCase) {
    change(plan.map((s, n) => n === i ? step : s));
  }
  return <div className="space-y-2">
    <div className="flex gap-2 items-center">
      <h3 className="font-semibold text-[13px]">{tr("检查步骤")}</h3>
      <span className="text-ink-muted">{plan.length} / 8</span>
      <span className="flex-1" />
      <Button size="sm" disabled={plan.length >= 8} onClick={() => change([...plan, { action: 'assert' }])}>
        <Plus size={14}/>{tr("添加步骤")}
      </Button>
    </div>
    <ol className="rounded-xl border border-line divide-y divide-line overflow-hidden">
      {plan.map((step, i) => <li key={i} className="flex gap-2 items-center py-2 px-3">
        <span className="text-ink-muted tabular-nums w-4">{i + 1}</span>
        {i === 0 ? <>
          <span className="w-32">{actions.window}</span>
          <span className="text-ink-secondary">{expectation(step)}</span>
        </> : <>
          <select className={selectStyle + ' w-32 shrink-0'} aria-label={tr("步骤 ") + (i + 1)}
            value={step.action} onChange={e => update(i, { action: e.target.value as DesktopAction })}>
            {Object.entries(actions).filter(([a]) => a !== 'window').map(([a, label]) =>
              <option key={a} value={a}>{label}</option>)}
          </select>
          {needsTarget(step.action) && <input aria-label={tr("目标 ") + (i + 1)} autoComplete="off" required
            className={field + ' w-1/4'} placeholder={tr("目标的完整标签")} maxLength={48} value={step.target || ''}
            onChange={e => update(i, { ...step, target: e.target.value })}/>}
          <input aria-label={tr("预期 ") + (i + 1)} autoComplete="off" className={field + ' flex-1'}
            required={needsText(step.action)} maxLength={80} value={step.expected || ''}
            placeholder={needsText(step.action) ? tr("预期出现的文字（必填）") : tr("预期出现的文字（选填）")}
            onChange={e => update(i, { ...step, expected: e.target.value })}/>
          <Button variant="ghost" size="sm" aria-label={tr("移除步骤 ") + (i + 1)} onClick={() => change(plan.filter((_, n) => n !== i))}>
            <Trash2 size={14}/>
          </Button>
        </>}
      </li>)}
    </ol>
    <p className="text-ink-muted leading-5">{tr("按顺序操作当前试运行窗口。请只填公开的界面文字，勿填账号或密码。搜索固定使用「测试」。")}</p>
  </div>;
}

export function ManualSteps({ plan }: Pick<Props, 'plan'>) {
  return <div className="space-y-3">
    <h3 className="text-[13px] font-semibold">{tr("手动检查")}</h3>
    <p className="text-ink-secondary">{tr("请切到试运行窗口，逐项核对后勾选。记录仅在此页临时保留，不会上传，也不计入自动通过。")}</p>
    {plan.map((s, i) => <label className="flex items-center gap-3 p-2 border-b border-line break-all" key={i}>
      <input type="checkbox" disabled={!validStep(s)}/>{i + 1}. {goal(s)}
      <span className="text-ink-secondary">{validStep(s) ? expectation(s) : tr("请先补全步骤")}</span>
    </label>)}
  </div>;
}
