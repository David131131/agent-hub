import { tr, language } from '../../i18n/index.js';
import { useState } from 'react';
import type { UsageRecord, UsageStage } from '../../../../src/core/usage';
import { agentMeta } from '../../shared/types';
import { Button } from '../ui/Button';
import { usageDetails } from './usage';

const scope={get turn() { return tr("整轮"); },get request() { return tr("单个请求"); },get delta() { return tr("本次增量"); },get unknown() { return tr("范围不明"); }};
const results={get started() { return tr("已开始"); },get ok() { return tr("完成"); },get failed() { return tr("失败"); },get cancelled() { return tr("取消"); }};
const continuation={get native() { return tr("原生续接"); },get history() { return tr("历史摘要"); },get fresh() { return tr("新上下文"); },get steer() { return tr("实时追加"); }};
const categories={get prompt() { return tr("任务"); },get system() { return tr("系统"); },get instructions() { return tr("规则"); },get references() { return tr("引用"); },get summary() { return tr("摘要"); },get attachments() { return tr("附件"); }};
const amount=(n?:number)=>n===undefined?tr("未报告"):n.toLocaleString(language());

function Call({row,stage}:{row:UsageRecord;stage:string}) {
  const {tokenUsage:d,contextChars:chars}=row;
  const time=new Date(row.start).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const agent=agentMeta(row.agent).shortName;
  return <details className="text-xs py-2 border-b border-line last:border-0 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer hover:text-ink text-ink-secondary">
      <span className="float-right text-ink font-medium tabular-nums">{row.inFlight ? tr("调用中") : row.result === 'started' ? tr("未收到结束记录") : amount(row.tokens)}{row.tokens!==undefined && ' Token'}</span>
      <span className="font-medium text-ink">{agent}</span> · {stage}
      {row.retry && tr(" · 重试")}{row.handoff && tr(" · 交接")}{row.continuation && ' · '+continuation[row.continuation]}
      {' · '}{time}
    </summary>
    <div className="mt-2 rounded-xl bg-canvas p-3 space-y-2 text-ink-secondary select-text">
      <p>{row.agent} · {results[row.result]} · {d ? scope[d.scope] : tr("范围未报告")}
        {row.duration!==undefined && ' · '+amount(row.duration)+' ms'}</p>
      {(row.grantId || row.runId || row.taskId) && <div className="text-[11px]">
        {row.grantId && <p>{tr("委托　")}{row.grantId}</p>}
        {row.runId && <p>{tr("运行　")}{row.runId}</p>}
        {row.taskId && <p>{tr("任务　")}{row.taskId}</p>}
      </div>}
      <dl className="grid grid-cols-[90px_1fr] gap-y-1">
        {usageDetails(d).map(({name,amount:n,note})=><div className="contents" key={name}>
          <dt>{name}</dt><dd className="tabular-nums text-ink">{amount(n)}
            {note && <span className="ml-2 text-ink-muted">{note}</span>}</dd>
        </div>)}
      </dl>
      {d?.scope==='unknown' && <p className="text-warn">{tr("这是原始报告，可能含前几轮的用量，不能据此判断本轮新增量。")}</p>}
      {chars && <p>{tr("Hub 传入的内容 · ")}{(Object.keys(categories) as (keyof typeof categories)[])
        .filter(k=>chars[k]!==undefined).map(k=>categories[k]+' '+amount(chars[k])+(k==='attachments'?tr(" 个"):tr(" 字符"))).join(' · ') || tr("未报告")}</p>}
      <p className="text-[11px] text-ink-muted">{tr("总数沿用服务商报告。各项可能重叠，字符数不能直接换算为 Token 或费用。")}</p>
    </div>
  </details>;
}

export function UsageDetail({records,kinds}:{records:UsageRecord[];kinds:Record<UsageStage,string>}) {
  const [limit,show]=useState(16);
  const [query,search]=useState('');
  const q=query.trim().toLowerCase();
  const list=records.filter(r=>!q || [r.grantId,r.taskId,r.runId,r.agent,agentMeta(r.agent).shortName,kinds[r.kind]]
    .some(s=>s?.toLowerCase().includes(q))).sort((a,b)=>b.start-a.start);
  // Inserting a newer call should not collapse an expanded detail.
  const occurrences = new Map<string, number>();
  const rowKey = (r: UsageRecord) => {
    const key = JSON.stringify([r.agent,r.start,r.grantId,r.runId,r.taskId,r.kind]);
    const n = occurrences.get(key) ?? 0;
    occurrences.set(key,n+1);
    return key + ':' + n;
  };
  return <div>
    <input className="w-full py-1.5 px-2.5 text-xs rounded-lg bg-canvas border border-line mb-1" type="search"
      aria-label={tr("筛选用量明细")} placeholder={tr("按成员、阶段、委托号、运行号或任务筛选")}
      value={query} onChange={e=>{search(e.target.value);show(16);}}/>
    {list.slice(0,limit).map(r=><Call key={rowKey(r)} row={r} stage={kinds[r.kind]}/>)}
    {!list.length && <p className="text-xs text-ink-muted py-2">{tr("没有匹配的调用记录。")}</p>}
    {list.length>limit && <Button size="sm" onClick={()=>show(limit+16)}>{tr("更多调用")}</Button>}
  </div>;
}
