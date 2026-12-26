import { language, tr } from '../../i18n';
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
  const partial=u.incomplete || u.calls>u.reported;
  const planning=u.planningCalls && (u.planningTokens>0 || u.rows.some(r=>r.kind==='lead' && r.tokens!=null));
  const timed=u.durationMs>0 || u.rows.some(r=>r.durationMs!=null);
  return <details className="rounded-lg bg-canvas px-3 py-2 text-ink-secondary tabular-nums" data-request-usage="">
    <summary className="cursor-pointer text-ink">
      <strong>{tr("完整需求用量")}</strong> · {tokens(u.reported?u.tokens:undefined)}
      {partial && <span className="text-warn"> · {tr("报告不完整")}</span>}
    </summary>
    <div className="space-y-1.5 mt-2">
      <p>{tr("规划 {0} 次",u.planningCalls)} · {tokens(planning?u.planningTokens:undefined)}
        {' · '}{tr("用量已报告 {0}/{1} 次",u.reported,u.calls)} · {tr("失败 {0} 次",u.failedCalls)}</p>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
        <span>{tr("输入")} · {count(u.input)}</span>
        <span>{tr("输出")} · {count(u.output)}</span>
        <span>{tr("缓存读取")} · {count(u.cacheRead)}</span>
        <span>{tr("累计调用耗时")} · {time(timed?u.durationMs:undefined)}</span>
      </div>
      <p className="text-ink-muted">{tr("按已关联的规划和执行记录统计。缓存读取单列，不重复相加。未报告的用量不计入合计。")}</p>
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
