import { useState } from 'react';
import { agentMeta } from '../../shared/routing';
import type { ValidationMode, ValidationProgress, ValidationSummary } from '../../../../src/core/validationPolicy';
import { language, tr } from '../../i18n';
import type { GoalUsage } from '../../shared/coordination';
import { repetition, selfUsage } from './model';

const number = (n:number)=> n.toLocaleString(language());

function share(value:number) {
  const format = (n:number)=>n.toLocaleString(language(),{style:'percent',maximumFractionDigits:1});
  if (value>0 && value<0.001) return '<'+format(0.001);
  if (value<1 && value>0.999) return '>'+format(0.999);
  return format(value);
}

function modeName(mode:ValidationMode) {
  return {economy:tr("节省"),smart:tr("智能"),deep:tr("深度"),native:tr("原生优先")}[mode];
}

export function evidenceText(p:ValidationProgress) {
  if (p.period) return tr("同一组 {0} 项检查已连续通过 {1} 轮",number(p.period),number(Math.floor(p.count/p.period)));
  const kind = {test:tr("测试"),typecheck:tr("类型检查"),build:tr("构建"),lint:tr("代码规范检查")}[p.kind];
  return tr("同一项检查已运行 {0} 次",number(p.count))+' · '+kind+' · '+
    (p.result==='passed' ? tr("最近一次通过") : tr("最近一次失败"));
}

export function ValidationRecord({entry}:{entry: ValidationSummary}) {
  const self = selfUsage(entry);
  const repeat = entry.mode==='native' ? undefined : repetition(entry);
  const scope = {
    focused:tr("重点验证"),standard:tr("常规验证"),investigation:tr("问题排查"),
  }[entry.scope];
  return <div data-validation-record="" className="space-y-1 min-w-0 text-xs leading-relaxed tabular-nums text-ink-secondary [overflow-wrap:anywhere]">
    <p className="flex flex-wrap gap-x-3">
      <span className="text-ink font-medium">{tr("验收策略")} · {modeName(entry.mode)} · {scope}</span>
      {entry.checks>0 && <span>{tr("观察到原生自测完成 {0} 次",number(entry.checks))}</span>}
      {entry.local!=null && <span>{tr("本机检查 {0} 项，未调用模型",number(entry.local))}</span>}
    </p>
    <p className="flex flex-wrap gap-x-2">
      <span>{tr("自测与调整")}</span>
      {self ? <>
        <span className="text-ink">{self.method==='estimated'?tr("阶段估算"):tr("实际报告")} · {tr("{0} Token",number(self.tokens))}</span>
        <span>{tr("整轮 {0} Token",number(self.total))}</span>
        {self.fraction!=null && <span>{tr("本轮占比 {0}",share(self.fraction))}</span>}
      </> : <span>{tr("未单独上报")}</span>}
    </p>
    {self?.method==='estimated' && <p className="text-ink-muted">
      {tr("估算仅统计本轮首次写入并完成项目检查后，后续模型请求上报的用量，含调整和总结。本机检查本身不消耗 Token。")}
    </p>}
    {!!entry.livePage && entry.livePage.runs > 0 && <p data-page-validation="" className="rounded-lg bg-hover px-2 py-1.5">
      {tr("开发中网页抽查 {0} 批，发现失败 {1} 批，未完整验证 {2} 批",number(entry.livePage.runs),number(entry.livePage.failures),number(entry.livePage.incomplete))}
      {entry.livePage.reads>0 && <span className="block">{tr("读取已有结果 {0} 次，其中自动复用 {1} 次",number(entry.livePage.reads),number(entry.livePage.unchanged))}</span>}
      <span className="block text-ink-muted">{tr("交付时独立验收。模型读取工具结果可能产生用量。")}</span>
    </p>}
    {entry.sleepObserved && <p>{tr("电脑在本轮工作期间进入过休眠。用时包含休眠时间，若任务中断，请先核对已有成果。")}</p>}
    {entry.extended && !entry.livePage?.runs && <p className="text-ink-muted">{tr("授权包含离线交互抽查。执行情况和结果见检查记录。")}</p>}
    {repeat && <p>{evidenceText(repeat)}</p>}
  </div>;
}

export function UsageEfficiency({usage}:{usage:GoalUsage}) {
  const entries = usage.validation;
  return entries?.length ? <SelfTestList entries={entries}/> : null;
}

// Usage can include many rounds. Keep their receipts out of the DOM when collapsed.
function SelfTestList({entries}:{entries:NonNullable<GoalUsage['validation']>}) {
  const [open,setOpen] = useState(false);
  return <details data-usage-efficiency="" className="text-ink-secondary" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer hover:text-ink">{tr("自测明细")} · {number(entries.length)}</summary>
    {open && <div className="mt-1.5 space-y-2">
      <ol tabIndex={0} aria-label={tr("自测明细")} className="max-h-56 overflow-y-auto divide-y divide-line select-text">
        {entries.map((entry,index)=><li key={index} className="py-1.5">
          {entry.member && <p className="mb-1 text-xs text-ink-secondary">
            {index+1} · {agentMeta(entry.member).shortName}
            {entry.priorAttempt && <> · {tr('修复或交接前的记录')}</>}
          </p>}
          <ValidationRecord entry={entry}/>
        </li>)}
      </ol>
      <p className="text-[11px] text-ink-muted">{tr("仅列出已观察到的自测。阶段用量属于对应轮次，不重复计入总量。")}</p>
    </div>}
  </details>;
}
