import { useRef, useState } from 'react';
import { ChevronRight, CircleCheck, CirclePause, Play, Square, UserRound } from 'lucide-react';
import { language, tr } from '../../i18n';
import type { GoalAction, GoalProgress } from '../../shared/goals';
import type { CoordinationRecord } from '../../shared/coordination';
import { Button } from '../ui/Button';
import { GoalMember } from '../pixel/GoalMember';
import { GroupSurface, hint } from '../workSessions/GroupSurface';
import { controls, deliveryState, modeName, workingMember } from './policy';
import { ScopeSummary } from './GoalOptions';

type Action=GoalAction['action'];
const stateLabel=(p:GoalProgress)=>({
  running:tr("正在推进"),pausing:tr("正在暂停"),paused:tr("已暂停"),waiting:tr("需要你处理"),
  interrupted:tr("已中断"),review:tr("等待审阅"),stopped:tr("已停止"),failed:tr("推进失败"),
})[p.state];

function decision(p:GoalProgress) {
  return p.decision && {
    stage:tr("是否开始下一阶段？"),repair:tr("是否允许修复？"),handoff:tr("是否允许交接？"),
    unchecked:tr("检查不完整，是否继续？"),blocked:tr("请先处理阻碍"),budget:tr("请核对用量与授权"),
  }[p.decision];
}

const actionName=(a:Action)=>({
  pause:tr("暂停推进"),takeover:tr("人工接管"),resume:tr("继续推进"),recover:tr("重新授权并恢复"),stop:tr("停止目标"),
})[a];

function consequence(a:Action) {
  return {
    pause:tr("暂停后续派发。已发出的调用仍可能继续运行并产生用量。"),
    takeover:tr("结束自动调度，保留当前成果。可在原会话手动继续。"),
    resume:tr("允许按当前目标和授权范围继续，后续调用可能产生用量。"),
    recover:tr("重新核对检查点并申请授权。批准后才能从检查点继续。"),
    stop:tr("停止持续开发，保留已有成果。已发生的用量不会退回。"),
  }[a];
}

interface Props {
  record:CoordinationRecord;
  disabled:boolean;
  open:(id:string)=>void;
  act:(command:GoalAction)=>Promise<CoordinationRecord|undefined>;
}

export function GoalStatus({record,disabled,open,act}:Props) {
  const {grant,progress:p}=record;
  const [confirm,ask]=useState<Action>();
  const lock=useRef(false);
  const policy=grant.autonomy;
  if (!p || !policy) return null;
  const completed=grant.tasks.filter(t=>p.done.includes(t.taskId)).length;
  const result=deliveryState(record);
  const index=p.state==='review' ? grant.tasks.length-1 : p.current;
  const current=grant.tasks[index];
  const worker=current && workingMember(record,current);
  const task=record.tasks.find(t=>t.taskId===current?.taskId);
  const session=worker?.sessionId;
  const actions=controls(p);
  const waiting=['paused','waiting','interrupted','failed'].includes(p.state);
  const next=!result && decision(p);
  const stageDecision=p.state==='waiting' && p.decision==='stage';
  const stageNote=stageDecision && <p className="text-warn">{tr("继续仅确认进入下一阶段，不授权修改测试。")}</p>;
  async function execute(action:Action) {
    if (disabled || !p || lock.current || !actions.includes(action)) return;
    lock.current=true;
    ask(undefined);
    try {
      const updated=await act({type:'goal',id:grant.id,revision:p.revision,action});
      if (action==='takeover' && session && updated?.progress?.state==='stopped' &&
        updated.tasks.some(t=>t.taskId===current.taskId && t.sessionId===session)) open(session);
    } finally { lock.current=false; }
  }
  const counts=<p className="text-ink-secondary tabular-nums">
    {tr("修复 {0}/{1} · 调整 {2}/{3} · 交接 {4}/{5}",p.repairs,policy.repairs,p.adjustments,policy.adjustments,p.handoffs,policy.handoffs)}
  </p>;
  return <div className="py-1.5 space-y-2" data-goal-progress="">
    <div className="rounded-xl bg-canvas p-3 space-y-2">
      <div className="flex flex-wrap gap-x-2 items-center">
        <strong role="status" className={waiting?'text-warn':'text-ink'}>{result||stateLabel(p)}</strong>
        <span className="text-ink-secondary">{modeName(policy.mode)}</span>
        <span className="ml-auto tabular-nums">{tr("完成 {0}/{1} · 剩余 {2}",completed,grant.tasks.length,grant.tasks.length-completed)}</span>
      </div>
      <div className="flex gap-1" aria-hidden="true">
        {grant.tasks.map(t=><span key={t.taskId} className={'h-1 rounded-full flex-1 '+
          (p.done.includes(t.taskId)?'bg-ink':t===current?'bg-ink-muted':'bg-line')}/>)}
      </div>
      {current && worker && <div className="flex items-center gap-2">
        <button type="button" className="flex items-center gap-2 min-w-0 text-left enabled:cursor-pointer enabled:hover:underline"
          disabled={!session} onClick={()=>session && open(session)}>
          <GoalMember agent={worker.member} phase={task?.phase} state={p.state}/>
          <span><span className="block text-ink-secondary">{tr("阶段 {0}",index+1)} · {worker.label}</span>
            <strong className="text-[13px]">{current.title}</strong></span>
          {session && <ChevronRight size={14} className="shrink-0"/>}
        </button>
      </div>}
      {next && <strong className="block text-warn">{next}</strong>}
      {!result && p.reason && <p className="whitespace-pre-wrap select-text">{tr(p.reason)}</p>}
      {stageNote}
      {counts}
      {!!actions.length && <div className="flex gap-1.5 flex-wrap">
        {actions.map(action=>{
          const Icon=action==='stop'?Square:action==='pause'?CirclePause:action==='takeover'?UserRound:Play;
          return <Button size="sm" key={action} disabled={disabled} variant={action==='resume'||action==='recover'?'primary':action==='stop'?'ghost':'secondary'}
            onClick={()=>action==='pause'?void execute(action):ask(action)}>
            <Icon size={12}/>{actionName(action)}
          </Button>;
        })}
      </div>}
    </div>
    <details>
      <summary className="cursor-pointer text-ink-secondary">{tr("阶段与决策记录")} · {p.events.length}</summary>
      <ol className="py-1.5 space-y-1">
        {grant.tasks.map(t=><li key={t.taskId} className="flex items-center gap-2">
          {p.done.includes(t.taskId)?<CircleCheck size={13} className="shrink-0"/>:<span className="w-3 text-center">·</span>}
          <span>{t.title} · {workingMember(record,t).label}</span>
          <span className="text-ink-secondary ml-auto shrink-0">{p.done.includes(t.taskId)?tr("已完成"):t===current?(result || stateLabel(p)):tr("未完成")}</span>
        </li>)}
      </ol>
      <ol className="divide-y divide-line max-h-52 overflow-y-auto select-text">
        {[...p.events].reverse().map((e,i)=><li key={i} className="py-1">
          <span className="text-ink-secondary">{new Date(e.at).toLocaleString(language())} {e.member} </span>
          {tr(e.message)} {e.head && <code title={e.head}>{e.head.slice(0,10)}</code>}
          {e.sessionId && <button type="button" className="cursor-pointer underline ml-1" onClick={()=>open(e.sessionId!)}>{tr("原会话")}</button>}
        </li>)}
      </ol>
    </details>
    {confirm && actions.includes(confirm) && <GroupSurface title={actionName(confirm)} close={()=>ask(undefined)} footer={<>
      <Button variant="ghost" onClick={()=>ask(undefined)}>{tr("取消")}</Button>
      <Button className="ml-auto" variant={confirm==='stop'?'danger':'primary'} disabled={disabled}
        onClick={()=>void execute(confirm)}>{tr("确认{0}",actionName(confirm))}</Button>
    </>}>
      <h3 className="font-semibold">{grant.goal}</h3>
      {current && <p>{worker?.label} · {current.title}</p>}
      {next && <strong className="block">{next}</strong>}
      <p className="whitespace-pre-wrap">{tr(p.reason)}</p>
      <p>{consequence(confirm)}</p>
      {confirm==='resume' && stageNote}
      {(confirm==='resume'||confirm==='recover') && <>
        <ScopeSummary fixedOwner={grant.strategy==='continue'} policy={policy} members={grant.backupMembers??[]}/>
        {counts}
        <p className={hint}>{tr("已调用 {0} / {1} 次 ·",record.calls,grant.callLimit)}{tr(" 授权截止 ")}{new Date(grant.expiresAt).toLocaleString(language())}</p>
      </>}
    </GroupSurface>}
  </div>;
}
