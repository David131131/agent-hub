import { language, tr } from '../../i18n';
import { usageSummary } from '../leadRouting/usage';
import type { GoalUsage } from '../../shared/coordination';

const count=(n?:number)=>n==null ? tr("未报告") : n.toLocaleString(language());
const tokens=(n?:number)=>n==null ? tr("未报告") : count(n)+' Token';
function time(ms?:number) {
  if (ms==null) return tr("未报告");
  if (ms<1000) return count(ms)+' ms';
  return (ms/1000).toLocaleString(language(),{maximumFractionDigits:1})+tr(" 秒");
}

export function RequestUsage({usage:u}:{usage:GoalUsage}) {
  const kind=new Map([
    ['lead',tr("对话与规划")],['task',tr("执行任务")],['consultation',tr("成员咨询")],['meeting',tr("全员评审")],
    ['adaptive',tr("动态复核")],['repair',tr("自动修复")],['conflict',tr("解决冲突")],['review',tr("总结")],
    ['direct',tr("直接执行")],['media',tr("媒体与附件")],['tool-test',tr("工具验证")],
  ]);
  const result=new Map([['ok',tr("已完成")],['cancelled',tr("已取消")],['failed',tr("失败")],['started',tr("已开始，结果未记录")]]);
  const summary=usageSummary(u);
  const planning=summary.local ? tr("本地推荐 · 规划 0 次") :
    u.planningCalls ? tr("规划 {0} 次",u.planningCalls) : tr("规划记录缺失");
  return <details className="rounded-lg bg-canvas px-3 py-2 text-ink-secondary tabular-nums" data-request-usage="">
    <summary className="cursor-pointer text-ink">
      <strong>{tr("完整需求用量")} · {tokens(summary.tokens)}</strong>
      {summary.incomplete && <span className="text-warn"> · {tr("报告不完整")}</span>}
      <span className="block text-ink-secondary">{planning} · {tokens(summary.planning)}
        {!!u.failedCalls && <span className="text-warn"> · {tr("失败 {0} 次",u.failedCalls)}</span>}
        {!!summary.missing && <span> · {tr("未上报 {0} 次",summary.missing)}</span>}
      </span>
    </summary>
    <div className="space-y-1.5 mt-2">
      <p>{tr("用量已报告 {0}/{1} 次",u.reported,u.calls)}
        {!!u.failedCalls && <> · {tr("失败调用已报告用量")} · {tokens(summary.failedTokens)}</>}
      </p>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
        <span>{tr("输入")} · {count(u.input)}</span>
        <span>{tr("输出")} · {count(u.output)}</span>
        <span>{tr("缓存读取")} · {count(u.cacheRead)}</span>
        <span>{tr("累计调用耗时")} · {time(summary.duration)}</span>
        <span>{tr("需求总耗时")} · {time(u.elapsedMs)}</span>
        <span>{tr("调用外时间（含等待）")} · {time(u.overheadMs)}</span>
      </div>
      <div className="space-y-1 text-ink-secondary">
        <p>{tr("统计已关联的规划和执行。缓存读取单列，不重复计入总量。")}</p>
        {!!u.failedCalls && <p>{tr("失败也可能消耗 Token，已报告的部分计入总量。")}</p>}
        {summary.incomplete && <p className="text-warn">{tr("记录不完整。未上报的用量未计入，实际消耗可能更高。")}</p>}
        {u.elapsedMs!=null && <p>{tr("总耗时从首次提交算起。并行调用可能重叠，调用外时间包含等待确认的时间。")}</p>}
      </div>
      {!!u.rows.length && <details>
        <summary className="cursor-pointer">{tr("调用明细")} · {u.rows.length}</summary>
        <ol className="max-h-56 overflow-y-auto divide-y divide-line select-text">
          {u.rows.map((row,i)=><li className="flex flex-wrap items-center gap-x-3 py-1.5" key={i}>
            <span className="font-medium text-ink">{row.agent} · {kind.get(row.kind)??row.kind}</span>
            <span className={row.status==='failed'?'text-err':''}>{result.get(row.status)??row.status}</span>
            <span className="ml-auto">{row.tokens==null?tr("Token 未报告"):tokens(row.tokens)} · {row.durationMs==null?tr("耗时未报告"):time(row.durationMs)}</span>
            {row.cacheRead!=null && <span>{tr("缓存读取")} · {count(row.cacheRead)}</span>}
          </li>)}
        </ol>
      </details>}
    </div>
  </details>;
}
