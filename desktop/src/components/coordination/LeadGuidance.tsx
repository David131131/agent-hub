import { AlertCircle, ArrowRight, ListChecks } from 'lucide-react';
import { minimumCalls } from '../strategy/model.js';
import { tr } from '../../i18n/index.js';
import type {
  CoordinationChoice, CoordinationRecord, CoordinationSetup, LeadSignal, LeadSignalKind,
} from '../../shared/coordination';
import { criterionState, needsAttention, type Criterion } from './guidance';
import { deliveryState, workingMember } from '../goals/policy';

function signalText(kind: LeadSignalKind) {
  const messages: Record<LeadSignalKind,string> = {
    confirmation: tr("正在等待批准，请查看 Agent Hub 的确认窗口。"),
    duplicate: tr("任务可能重复，请核对分工范围。"),
    overlap: tr("可能修改相同文件，请核对先后顺序。"),
    noCriteria: tr("缺少验收标准，请先明确怎样算完成。"),
    waiting: tr("成员正在等待协助，请到原会话处理。"),
    quiet: tr("近期没有新进展，请查看原会话再决定是否停止。"),
    blocked: tr("任务受阻，请核对原因和前置任务。"),
    conflict: tr("组合存在冲突，请先核对重叠改动。"),
    failed: tr("请先查看失败证据，再决定如何修复。"),
    stale: tr("工作版本已变化，请重新核对最新版本。"),
    unverified: tr("验收依据不足，请补充检查或手动验证。"),
    budget: tr("请核对可用额度和本次调用上限。"),
    unknownUsage: tr("部分用量未报告，当前统计可能不完整。"),
    interrupted: tr("任务已中断，请先核对原会话的最后进度。"),
    noChange: tr("未发现新改动，请核对成员回复和任务范围。"),
    stopped: tr("任务已停止，请核对已完成的改动。"),
    review: tr("请审阅候选版本，逐项核对验收标准。"),
    running: tr("成员正在执行，可在原会话查看进展。"),
    draft: tr("草稿已就绪，请在工作会话核对后手动发送。"),
    deliveryUnknown: tr("送达情况未知，请先查看原会话，避免重复派发。"),
    separate: tr("各版本需分别审阅，尚无统一验收结论。"),
  };
  return messages[kind];
}

function Signal({signal,owner}:{signal:LeadSignal;owner?:string}) {
  return <div className="min-w-0">
    <p>{owner && <strong>{owner} · </strong>}{signalText(signal.kind)}</p>
    {!!signal.files?.length && <p className="text-xs font-mono text-ink-secondary select-text">
      {signal.files.join(', ')}
    </p>}
  </div>;
}

export function PlanAdvice({setup,choice}:{setup:CoordinationSetup;choice:CoordinationChoice}) {
  const advice=setup.advice;
  if (!advice) return null;
  const strategy=choice.tasks.length===1 ? 'single' : choice.afterFirst ? 'sequence' : 'parallel';
  const reason=choice.autonomy && choice.tasks.length>1 ? tr("按依赖顺序推进。后续阶段新建会话，在上一版本上继续。") :
    strategy==='single' ? tr("一项任务由一位成员完成，无需交接。") :
    strategy==='sequence' ? (setup.forcedSequence && tr(setup.forcedSequence)) || tr("先取得第一项的候选版本，再开始第二项。") :
      tr("两项任务可各自推进，完成后核对各自的改动。");
  const signals=advice.signals.filter(s=>(!s.taskId || choice.tasks.some(t=>t.taskId===s.taskId)) &&
    (s.kind!=='budget' || setup.remaining===undefined || setup.remaining<minimumCalls(choice)) &&
    (choice.tasks.length>1 || !['duplicate','overlap'].includes(s.kind)));
  return <div className="px-4 mt-1 text-ink-secondary" data-lead-advice="">
    {!choice.strategy && <p>{strategy===advice.strategy ? tr("建议理由") : tr("当前安排")} · {reason}</p>}
    {signals.map((signal,i)=><div key={i} className="mt-1 text-warn flex items-start gap-1.5">
      <AlertCircle size={13} className="shrink-0 mt-0.5"/>
      <Signal signal={signal} owner={choice.tasks.find(t=>t.taskId===signal.taskId)?.title}/>
    </div>)}
  </div>;
}

function stateText(state:Criterion['state']) {
  return {
    planned:tr("计划中"), waiting:tr("等待结果"), failed:tr("检查失败"), outdated:tr("旧版本，仅供参考"),
    unchecked:tr("缺少可核对的证据"), checksPassed:tr("自动检查通过，业务目标待人工验收"),
    manual:tr("需人工验收"),
  }[state];
}

interface GuidanceProps {
  record: CoordinationRecord;
  stale: boolean;
  evidence: (taskId?: string)=>void;
  assist: (runId: string)=>void;
  work: (sessionId: string)=>void;
}

function nextAction(signal: LeadSignal, {record,evidence,assist,work}: GuidanceProps) {
  const task=record.tasks.find(t=>t.taskId===signal.taskId);
  const runId=task?.round?.id;
  const session=task?.sessionId;
  if (signal.kind==='waiting' && task?.phase==='waiting' && runId)
    return {label:tr("处理协助"), run:()=>assist(runId)};
  if (signal.kind==='failed' && runId)
    return {label:tr("查看失败依据"), run:()=>evidence(signal.taskId)};
  if (record.combination && (signal.kind==='conflict' || (signal.kind==='failed' && !signal.taskId)))
    return {label:tr("核对证据"), run:()=>evidence()};
  if (session && ['quiet','blocked','deliveryUnknown','draft','stopped','interrupted','noChange'].includes(signal.kind))
    return {label:tr("定位原会话"), run:()=>work(session)};
}

export function LeadGuidance(props: GuidanceProps) {
  const {record,stale,evidence}=props;
  const {advice,grant}=record;
  if (!advice) return null;
  if (stale) return <p className="text-warn">{tr("进度未能核实，请刷新后再核对验收结论。")}</p>;
  const signals=deliveryState(record) ? advice.signals.filter(s=>s.kind!=='review') : advice.signals;
  const [first,...more]=signals;
  const pending=signals.filter(s=>needsAttention(s.kind)).length;
  const action=first && nextAction(first,props);
  const owner=(s:LeadSignal)=>{
    const item=grant.tasks.find(t=>t.taskId===s.taskId);
    if (!item) return;
    const {label}=workingMember(record,item);
    return grant.tasks.some(t=>t!==item && workingMember(record,t).label===label) ? label+' · '+item.title : label;
  };
  return <div className="space-y-2 py-1" data-lead-advice="">
    {first && <div className="flex gap-2 items-start">
      <span className={'inline-flex items-center gap-1 shrink-0 font-semibold '+(needsAttention(first.kind)?'text-warn':'text-ink')}>
        <ArrowRight size={13}/>{tr("下一步")}
      </span>
      <div className="space-y-1 min-w-0">
        <Signal signal={first} owner={owner(first)}/>
        {!!more.length && <details>
          <summary className="cursor-pointer text-ink-secondary">{tr("其他提示")} · {more.length}</summary>
          {more.map((s,i)=><div key={i} className={'mt-1 '+(needsAttention(s.kind)?'text-warn':'text-ink-secondary')}>
            <Signal signal={s} owner={owner(s)}/>
          </div>)}
        </details>}
      </div>
      <div className="ml-auto shrink-0 flex flex-col items-end gap-1">
        {!!pending && <span className="rounded-md px-2 py-0.5 bg-warn-soft text-warn">{tr("需我处理 {0} 项",pending)}</span>}
        {action && <button type="button" className="px-2 py-0.5 cursor-pointer rounded-md underline underline-offset-2 hover:bg-hover"
          onClick={action.run}>{action.label}</button>}
      </div>
    </div>}
    {!!advice.criteria.length && <details className="rounded-lg bg-canvas px-3 py-2" data-criteria="">
      <summary className="cursor-pointer font-medium">
        <ListChecks size={14} className="inline mx-1.5"/>{tr("验收清单")} · {advice.criteria.length}
      </summary>
      <div className="divide-y divide-line">
        {advice.criteria.map((row,index)=>{
          const task=record.tasks.find(t=>t.taskId===row.taskId);
          const item=grant.tasks.find(t=>t.taskId===row.taskId);
          const state=criterionState(record,row);
          const combo=!!row.head && row.head===record.combination?.head;
          const linked=combo || (!!row.head && row.head===task?.round?.head);
          return <div key={index} className="py-2 space-y-1">
            <p className="font-medium">{item?.title || row.taskId}</p>
            <p className="whitespace-pre-wrap select-text">{row.acceptance || tr("原计划未列出验收条件")}</p>
            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-ink-secondary">
              <span className={state==='failed'?'text-err':['unchecked','outdated','manual'].includes(state)?'text-warn':''}>
                {stateText(state)}
              </span>
              {row.total>0 && !['planned','waiting','outdated','unchecked'].includes(state) && <span>{tr("{0}/{1} 项通过",row.passed,row.total)}</span>}
              {row.head ? <code className="select-text" title={row.head}>{combo?tr("组合版本"):tr("版本")} · {row.head.slice(0,10)}</code> :
                <span>{tr("未记录版本")}</span>}
              {linked && <button type="button" className="cursor-pointer ml-auto underline underline-offset-2"
                onClick={()=>evidence(combo?undefined:row.taskId)}>{tr("核对证据")}</button>}
            </div>
          </div>;
        })}
      </div>
    </details>}
  </div>;
}
