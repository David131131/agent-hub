import { language, tr } from '../../i18n';
import { UsageEfficiency } from '../validation';
import { usageSummary } from '../leadRouting/usage';
import { LocalMetrics, phaseLabel, ReasoningNote, TokenBreakdown } from '../handoff914/UsageMetrics';
import { agentMeta } from '../../shared/types';
import type { GoalUsage } from '../../shared/coordination';

const count=(n?:number)=>n==null ? tr("未报告") : n.toLocaleString(language());
const tokens=(n?:number)=>n==null ? tr("未报告") : count(n)+' Token';
function time(ms?:number) {
  if (ms==null) return tr("未报告");
  if (ms<1000) return count(ms)+' ms';
  return <span className="whitespace-nowrap">{(ms/1000).toLocaleString(language(),{maximumFractionDigits:1})}{tr(" 秒")}</span>;
}

export function RequestUsage({usage:u,directImage=false}:{usage:GoalUsage;directImage?:boolean}) {
  const kind=new Map([
    ['lead',tr("对话与规划")],['task',tr("执行任务")],['consultation',tr("成员咨询")],['meeting',tr("全员评审")],
    ['adaptive',tr("动态复核")],['repair',tr("自动修复")],['conflict',tr("解决冲突")],['review',tr("总结")],
    ['handoff',tr("交接")],['retry',tr("重试")],['direct',tr("直接执行")],['media',tr("媒体与附件")],['tool-test',tr("工具验证")],
  ]);
  const result=new Map([['ok',tr("已完成")],['cancelled',tr("已取消")],['failed',tr("失败")],['started',tr("已开始，结果未记录")]]);
  const summary=usageSummary(u);
  const total=summary.pending
    ? (summary.tokens==null ? tr("等待用量报告") : tr("已报告 {0} Token",count(summary.tokens)))
    : tokens(summary.tokens);
  const showMetrics=!summary.pending || !!u.reported || summary.incomplete;
  const planning=summary.local ? tr("本地推荐 · 规划 0 次") :
    u.planningCalls ? tr("规划 {0} 次",u.planningCalls) : tr("规划记录缺失");
  return <details className="@container mt-2 rounded-lg bg-canvas px-3 py-2 text-xs leading-relaxed text-ink-secondary tabular-nums [overflow-wrap:anywhere]" data-request-usage="">
    <summary className="cursor-pointer text-ink">
      <strong>{tr("完整需求用量")} · {total}</strong>
      {summary.incomplete && <span className="text-warn"> · {tr("报告不完整")}</span>}
      <span className="block text-pretty text-ink-secondary">
        {directImage && !u.planningCalls ? <span>{tr("直接生图")}</span> : <span>{planning} · {tokens(summary.planning)}</span>}
        {!!summary.mediaCalls && <span> · {tr("媒体 {0} 次",summary.mediaCalls)} · {tokens(summary.media)}</span>}
        {!!summary.executionCalls && <span> · {tr("执行 {0} 次",summary.executionCalls)}
          {(!summary.pending || summary.execution!=null) && <> · {tokens(summary.execution)}</>}</span>}
        {!!u.failedCalls && <span className="text-warn whitespace-nowrap"> · {tr("失败 {0} 次",u.failedCalls)}</span>}
        {!!summary.pending && <span className="whitespace-nowrap"> · {tr("调用中 {0} 次",summary.pending)}</span>}
        {!!summary.missing && <span className="whitespace-nowrap"> · {tr("未上报 {0} 次",summary.missing)}</span>}
      </span>
    </summary>
    <div className="space-y-1.5 mt-2">
      <p>{tr("用量已报告 {0}/{1} 次",u.reported,u.calls)}
        {!!u.failedCalls && <> · {tr("其中失败调用")} · {tokens(summary.failedTokens)}</>}
      </p>
      {showMetrics && <div className="grid grid-cols-1 @[360px]:grid-cols-2 gap-x-2 gap-y-1">
        <span>{tr("输入")} · {count(u.input)}</span>
        <span>{tr("输出")} · {count(u.output)}</span>
        <TokenBreakdown entry={u}/>
        <span>{tr("缓存读取")} · {count(u.cacheRead)}{summary.cacheInInput && <>{' '}{tr("（已计入输入）")}</>}</span>
        <span>{tr("累计调用耗时")} · {time(summary.duration)}</span>
        {!summary.pending && <>
          <span>{tr("需求总耗时")} · {time(u.elapsedMs)}</span>
          <span>{tr("调用外时间（含等待）")} · {time(u.overheadMs)}</span>
        </>}
      </div>}
      {(u.localChecks!=null || u.handoffMs!=null) && <div className="flex flex-wrap gap-x-3">
        <LocalMetrics usage={u} time={time}/>
      </div>}
      <div className="space-y-1 text-ink-secondary text-[11px] leading-relaxed">
        <ReasoningNote usage={u}/>
        {showMetrics && <p>{summary.mediaCalls ? tr("含关联的规划、附件处理、创作和执行。缓存读取单列。") : tr("统计已关联的规划和执行。缓存读取单列，不重复计入总量。")}</p>}
        {!!u.failedCalls && <p>{tr("失败也可能消耗 Token，已报告的部分计入总量。")}</p>}
        {summary.incomplete && <p className="text-warn">{tr("记录不完整。未上报的用量未计入，实际消耗可能更高。")}</p>}
        {u.elapsedMs!=null && <p>{tr("总耗时从首次提交算起。并行调用可能重叠，调用外时间包含等待确认的时间。")}</p>}
      </div>
      {!!u.rows.length && <details>
        <summary className="cursor-pointer">{tr("调用明细")} · {u.rows.length}</summary>
        <ol tabIndex={0} aria-label={tr("调用明细")} className="max-h-64 overflow-y-auto divide-y divide-line select-text">
          {u.rows.map((row,i)=>{
            const native=!!agentMeta(row.agent).cli;
            const waiting=row.inFlight && row.status==='started' && row.stage==='execution' && row.tokens==null;
            const phase=phaseLabel(row.phase);
            const stage=row.stage==='planning' ? tr("规划") : row.stage==='execution' ? phase || tr("执行阶段") : undefined;
            const breakdown=row.input!=null || row.output!=null || row.cacheRead!=null || row.uncachedInput!=null || row.reasoning!=null;
            return <li className="space-y-0.5 py-2" key={i}>
              <div className="flex flex-wrap gap-x-2">
                <span className="font-medium text-ink">{row.agent} · {stage ?? kind.get(row.kind) ?? row.kind}</span>
                {stage && !phase && !['lead','task'].includes(row.kind) && <span>{kind.get(row.kind)??row.kind}</span>}
                <span className={row.status==='failed'?'text-err':''}>{waiting?tr("调用中"):result.get(row.status)??row.status}</span>
                <span className="ml-auto">{waiting?tr("等待用量报告"):<>{
                  row.tokens==null?tr("Token 未报告"):tokens(row.tokens)} · {row.durationMs==null?tr("耗时未报告"):time(row.durationMs)}</>}</span>
              </div>
              {breakdown ? <p className="flex flex-wrap gap-x-3">
                <span>{native ? tr("原生输入") : tr("输入")} {count(row.input)}
                  {row.cacheRead!=null && row.cacheInInput===true && <> {tr("（含缓存读取 {0}）",count(row.cacheRead))}</>}</span>
                <span>{tr("输出")} {count(row.output)}</span>
                <TokenBreakdown entry={row}/>
                {row.cacheRead!=null && row.cacheInInput!==true && <span>{tr("缓存读取")} {count(row.cacheRead)} · {
                  row.cacheInInput===false ? tr("未计入输入") : tr("与输入的关系未报告")
                }</span>}
              </p> : !waiting && <p>{tr("客户端未报告输入和输出明细。")}</p>}
              {row.promptChars!=null && <p className="text-ink-muted">{tr("Hub 传入指令 {0} 字符",count(row.promptChars))}</p>}
            </li>;
          })}
        </ol>
        {u.rows.some(row=>row.promptChars!=null) && <p className="text-[11px]">
          {tr("原生客户端可能另带历史和工具结果。指令字符数不能换算为 Token。")}
        </p>}
      </details>}
      <UsageEfficiency usage={u}/>
    </div>
  </details>;
}
