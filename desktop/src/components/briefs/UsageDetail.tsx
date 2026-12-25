import { useState } from 'react';
import type { UsageRecord, UsageStage } from '../../../../src/core/usage';
import { agentMeta } from '../../shared/types';
import { Button } from '../ui/Button';
import { usageDetails } from './usage';

const scope={turn:'整轮',request:'单个请求',delta:'本次增量',unknown:'范围不明'};
const results={started:'已开始',ok:'完成',failed:'失败',cancelled:'取消'};
const continuation={native:'原生续接',history:'历史摘要',fresh:'新上下文',steer:'实时追加'};
const categories={prompt:'任务',system:'系统',instructions:'规则',references:'引用',summary:'摘要',attachments:'附件'};
const amount=(n?:number)=>n===undefined?'未报告':n.toLocaleString('zh-CN');

function Call({row,stage}:{row:UsageRecord;stage:string}) {
  const {tokenUsage:d,contextChars:chars}=row;
  const time=new Date(row.start).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const agent=agentMeta(row.agent).shortName;
  return <details className="text-xs py-2 border-b border-line last:border-0 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer hover:text-ink text-ink-secondary">
      <span className="float-right text-ink font-medium tabular-nums">{row.inFlight ? '调用中' : row.result === 'started' ? '未收到结束记录' : amount(row.tokens)}{row.tokens!==undefined && ' Token'}</span>
      <span className="font-medium text-ink">{agent}</span> · {stage}
      {row.retry && ' · 重试'}{row.handoff && ' · 交接'}{row.continuation && ' · '+continuation[row.continuation]}
      {' · '}{time}
    </summary>
    <div className="mt-2 rounded-xl bg-canvas p-3 space-y-2 text-ink-secondary select-text">
      <p>{row.agent} · {results[row.result]} · {d ? scope[d.scope] : '范围未报告'}
        {row.duration!==undefined && ' · '+amount(row.duration)+' ms'}</p>
      {(row.grantId || row.runId || row.taskId) && <div className="text-[11px]">
        {row.grantId && <p>委托　{row.grantId}</p>}
        {row.runId && <p>运行　{row.runId}</p>}
        {row.taskId && <p>任务　{row.taskId}</p>}
      </div>}
      <dl className="grid grid-cols-[90px_1fr] gap-y-1">
        {usageDetails(d).map(({name,amount:n,note})=><div className="contents" key={name}>
          <dt>{name}</dt><dd className="tabular-nums text-ink">{amount(n)}
            {note && <span className="ml-2 text-ink-muted">{note}</span>}</dd>
        </div>)}
      </dl>
      {d?.scope==='unknown' && <p className="text-warn">这是原始报告，可能含前几轮的用量，不能据此判断本轮新增量。</p>}
      {chars && <p>Hub 传入的内容 · {(Object.keys(categories) as (keyof typeof categories)[])
        .filter(k=>chars[k]!==undefined).map(k=>categories[k]+' '+amount(chars[k])+(k==='attachments'?' 个':' 字符')).join(' · ') || '未报告'}</p>}
      <p className="text-[11px] text-ink-muted">总数沿用服务商报告。各项可能重叠，字符数不能直接换算为 Token 或费用。</p>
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
      aria-label="筛选用量明细" placeholder="按成员、阶段、委托号、运行号或任务筛选"
      value={query} onChange={e=>{search(e.target.value);show(16);}}/>
    {list.slice(0,limit).map(r=><Call key={rowKey(r)} row={r} stage={kinds[r.kind]}/>)}
    {!list.length && <p className="text-xs text-ink-muted py-2">没有匹配的调用记录。</p>}
    {list.length>limit && <Button size="sm" onClick={()=>show(limit+16)}>更多调用</Button>}
  </div>;
}
