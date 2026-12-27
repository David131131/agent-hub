import { language, tr } from '../../i18n';
import type { GoalUsage } from '../../shared/coordination';
type ReceiptRow = GoalUsage['rows'][number];

export function phaseLabel(phase: ReceiptRow['phase']) {
  if (phase === 'development') return tr("开发");
  if (phase === 'verification') return tr("验收");
  if (phase === 'repair') return tr("修复");
}

// Both new totals are supplied by the host. Never subtract cache counts
// whose relationship to input is unknown, or add reasoning to the output.
export function TokenBreakdown({entry}: {entry: Pick<GoalUsage, 'uncachedInput' | 'reasoning'>}) {
  return <>
    {entry.uncachedInput != null && <span>{tr("已知非缓存输入")} · {entry.uncachedInput.toLocaleString(language())}</span>}
    {entry.reasoning != null && <span>{tr("已报告思考用量")} · {entry.reasoning.toLocaleString(language())}</span>}
  </>;
}

export function LocalMetrics({usage, time}: {usage:GoalUsage; time:(ms:number)=>React.ReactNode}) {
  return <>
    {usage.handoffMs != null && <span>{tr("图片核验到委托（含等待）")} · {time(usage.handoffMs)}</span>}
    {usage.localChecks != null && <span>{tr("本机检查 {0} 项，未调用模型",usage.localChecks)}</span>}
  </>;
}

export function ReasoningNote({usage}: {usage:GoalUsage}) {
  if (usage.reasoning == null && !usage.rows.some(row=>row.reasoning!=null)) return null;
  return <p>{tr("思考用量可能已计入输出，不再加到总数。")}</p>;
}
