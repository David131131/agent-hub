import { tr } from '../../i18n/index.js';
import { repairBrief } from '../../shared/repairBrief';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, GitMerge, CircleHelp, FileDiff, RefreshCw, Square, Users } from 'lucide-react';
import type { CoordinatedTask, CoordinationAction, CoordinationProps, CoordinationRecord } from '../../shared/coordination';
import type { WorkRound, WorkCombination } from '../../shared/workSessions';
import { alertLabel } from '../briefs/usage';
import { EvidenceBrief } from '../briefs/Brief';
import { InlineResults } from '../deliverables/InlineResults';
import { AgentDot } from '../ui/Icons';
import { Button } from '../ui/Button';
import { GroupSurface } from '../workSessions/GroupSurface';
import { active as liveRound, continuityName, usage } from '../workSessions/model';
import { ActivityClock, CheckActivity, Phase } from '../workSessions/ProgressLine';
import { activityLabel, extraActivity, needsHelp, progressMessage, queued } from '../workSessions/progress';
import { modeLabel } from '../strategy/model';
import { RequestUsage } from '../strategy/RequestUsage';
import { ScopeSummary } from '../goals/GoalOptions';
import { deliveryState, workingMember } from '../goals/policy';
import { GoalStatus } from '../goals/GoalStatus';
import { LeadGuidance } from './LeadGuidance';
import { draftDestination, oldEvidence, offerFor } from './guidance';
import { ReassignDraft } from './ReassignDraft';
import { canRepair, combinationLabel, recordLabel, running, taskLabel } from './model';
import { Consult, Evidence, outdated, verification } from './Details';

interface ProgressProps extends CoordinationProps {
  repairDrafts?: string[];
  record:CoordinationRecord; pending:string; stale:boolean; refresh:()=>void;
  act:(command:CoordinationAction)=>Promise<CoordinationRecord|undefined>;
}
type Screen = {type:'evidence';taskId?:string} | {type:'stop';taskId?:string} |
  {type:'repair';taskId:string} | {type:'consult'} |
  {type:'reassign';taskId:string;source:CoordinationRecord};

const stoppable = (task: CoordinatedTask) =>
  ['queued','running','waiting','checking','confirming'].includes(task.phase);

export function CoordinationProgress(props: ProgressProps) {
  const { record, pending, stale, plan, act, refresh, onOpenWork, onReview, onPreview, onAssistance } = props;
  const {grant, phase, tasks, combination, calls} = record;
  const active = running(record);
  const independent=grant.strategy==='review';
  const readyForReview=independent && phase==='completed';
  const reviewers=independent ? props.reviewers.filter(m=>!grant.tasks.some(t=>t.member===m.id)) : props.reviewers;
  const canReview=reviewers.some(m=>!!m.fingerprint && !m.blocked);
  const progress=grant.autonomy && phase!=='draft' ? record.progress : undefined;
  const locked = !!pending && pending!=='status';
  const [screen, show] = useState<Screen>();
  const [localDrafts, mark] = useState<string[]>([]);
  const repaired = [...localDrafts,...(props.repairDrafts ?? [])];
  const mounted = useRef(false);
  const close = () => show(undefined);
  const taskId = screen && 'taskId' in screen ? screen.taskId : undefined;
  const target = tasks.find(t=>t.taskId===taskId);
  const selected = grant.tasks.find(t=>t.taskId===taskId);
  const result = taskId ? target?.round : combination;
  const stamp = JSON.stringify([grant.id,phase,progress?.revision,tasks.map(t=>[t.taskId,t.sessionId,t.phase,t.round?.id,t.round?.head,t.evidence,t.reassigned?.sessionId]),
    combination?.id,combination?.phase,combination?.head,combination?.stale,stale,props.repairDrafts]);
  useLayoutEffect(()=>{
    // A changing task must invalidate an action confirmation, not an edited review draft.
    show(current=>current?.type==='consult' || current?.type==='reassign' ? current : undefined);
  },[stamp]);
  useLayoutEffect(()=>{ mounted.current=true;return ()=>{mounted.current=false;}; },[]);

  function previewable(output: WorkRound|WorkCombination) {
    return !outdated(output) && !stale && !!output.head && ['pending','failed'].includes(output.phase) &&
      ('inputs' in output || output.canReview);
  }
  function buttons(output: WorkRound|WorkCombination, id?:string) {
    const live = !outdated(output) && !stale && !oldEvidence(tasks.find(t=>t.taskId===id));
    const hasPreview = live && previewable(output);
    return <>
      <Button size="sm" variant="ghost" onClick={()=>show({type:'evidence',taskId:id})}><FileDiff size={13}/>{tr("查看证据")}</Button>
      {output.canReview && live && <Button size="sm" disabled={locked} onClick={()=>onReview(output.id)}>
        {output.phase==='published'?tr("查看采纳记录"):tr("审阅候选")}</Button>}
      {hasPreview && <Button size="sm" disabled={locked} onClick={()=>onPreview(output.id)}>{tr("预览版本")}</Button>}
    </>;
  }

  async function confirm() {
    if (locked || !screen) return;
    close();
    if (screen.type==='stop' && active && (!taskId || (target && stoppable(target)))) {
      await act({type:'stop',id:grant.id,...(taskId?{taskId}:{})});
    } else if (screen.type==='repair' && !stale && target && canRepair(record,target) && !repaired.includes(screen.taskId)) {
      const updated = await act({type:'repair',id:grant.id,taskId:screen.taskId});
      if (!mounted.current || !updated) return;
      const changed = updated.tasks.find(t=>t.taskId===screen.taskId);
      mark(prev=>[...prev,screen.taskId]);
      if (changed?.sessionId && changed.sessionId===target.sessionId) onOpenWork(changed.sessionId);
    }
  }

  return <>
    <header className="px-4 py-3 space-y-1 border-b border-line">
      <div className="flex items-center gap-2">
        <Users size={14}/><strong className="text-[13px]">{progress ? tr("持续开发") : tr("Lead 协调")}</strong>
        {!progress && <span role="status" className={phase==='failed'||phase==='interrupted'?'text-warn':'text-ink-secondary'}>{recordLabel[phase]}</span>}
        <Button size="sm" variant="ghost" className="ml-auto" disabled={!!pending} onClick={refresh}>
          <RefreshCw className={pending==='status'?'animate-spin':''} size={13}/>{tr("查看进度")}</Button>
      </div>
      <h4 className="font-semibold text-sm">{grant.goal}</h4>
      {grant.strategy && <p className="text-ink-secondary">{modeLabel(grant.strategy)}</p>}
      {readyForReview && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-canvas px-3 py-2">
        <span className="flex-1 min-w-0 text-ink-secondary">{canReview ?
          tr("开发已结束。选择另一位成员，只起草复核请求，不自动发送。") :
          tr("暂无其他可用的只读复核成员。")}</span>
        <Button size="sm" variant="primary" disabled={!canReview||stale||locked}
          onClick={()=>show({type:'consult'})}>{tr("起草独立评审")}</Button>
      </div>}
      {progress && <GoalStatus key={JSON.stringify([grant.id,progress.revision,progress.state,progress.current,stale])}
        record={record} disabled={!!pending||stale} open={onOpenWork} act={act}/>}
      <LeadGuidance record={record} stale={stale} assist={onAssistance} work={onOpenWork}
        evidence={id=>show({type:'evidence',taskId:id})}/>
      {!deliveryState(record) && record.message!==progress?.reason && <p className="text-ink-secondary">{tr(record.message)}</p>}
      {record.usage && <RequestUsage usage={record.usage}/>}
      <p className="text-ink-secondary tabular-nums">
        {phase!=='draft' && tr("执行阶段 · ")}{tr("已调用 {0} / {1} 次 ·",calls,grant.callLimit)}
        {phase==='draft'?tr(" 仅生成草稿，未派发"):tr(" 授权截止 ") + new Date(grant.expiresAt).toLocaleString()}</p>
      {phase!=='draft' && <p className="text-ink-secondary tabular-nums">
        {record.reportedTokens===undefined
          ? tasks.some(t=>t.round?.tokens !== undefined) ? tr("仅有成员用量记录，未汇总总量") : active ? tr("等待用量报告") : tr("Token 总量未报告")
          : tr("已报告 ")+record.reportedTokens.toLocaleString()+' Token'}
        {!!record.unreportedCalls && tr(" · 另有 ")+record.unreportedCalls+tr(" 次未报告")}
        {' · '}{alertLabel(grant.tokenAlert)}
      </p>}
      {!!grant.tokenAlert && (record.reportedTokens??0)>=grant.tokenAlert &&
        <p role="status" className="text-warn">{tr("已达到提醒值。")}{active && tr("下一次可控派发前需确认，已发出的请求仍可能产生用量。")}</p>}
      {phase==='interrupted' && <p className="text-warn">{tr("请到原会话核对已送达的任务和工作版本。不会自动重做。")}</p>}
      {phase==='failed' && (stale || record.advice?.signals[0]?.kind!=='failed') && <p className="text-warn">{tr("请先核对失败项与检查记录。需要修改时，在对应会话确认后再执行。")}</p>}
      <details className="text-ink-secondary">
        <summary className="cursor-pointer">{tr("查看委托范围")}</summary>
        <div className="space-y-1.5 mt-2 select-text">
          <p>{grant.ref}{tr(" · 基线 ")}{grant.base || tr("未记录")}</p>
          <p>{tr("委托号　")}{grant.id}{phase!=='draft' && tr(" · 授权时长 ") + grant.minutes + tr(" 分钟")}</p>
          <p>{grant.strategy?modeLabel(grant.strategy):grant.tasks.length===1?tr("单人执行"):grant.afterFirst?tr("依次执行"):tr("允许并行")}{grant.combine && tr(" · 组合检查")}</p>
          {grant.autonomy && <ScopeSummary fixedOwner={grant.strategy==='continue'} policy={grant.autonomy} members={grant.backupMembers??[]}/>}
          {grant.tasks.map(row=><details key={row.taskId}>
            <summary className="cursor-pointer">{row.label} · {row.title}</summary>
            <p>{row.member} · {tr(row.reason)} {row.liveInput && phase!=='draft' && tr(" · 申请实时补充")}</p>
            <p>{tr("工作会话　")}{tasks.find(t=>t.taskId===row.taskId)?.sessionId || tr("未记录")}</p>
            {row.candidateId && <p>{tr("原候选　")}{row.candidateId} · {row.candidateHead || tr("未记录版本")}</p>}
            <p className="whitespace-pre-wrap">{row.prompt}</p>
          </details>)}
        </div>
      </details>
    </header>

    <div className="divide-y divide-line px-4">
      {grant.tasks.map(item=>{
        const worker=workingMember(record,item);
        const task = tasks.find(t=>t.taskId===item.taskId);
        const round = task?.round;
        const current = active && !stale && round && liveRound(round) && round.ended == null &&
          (round.phase === task?.phase || (task?.phase === 'queued' && queued(round)));
        const latest = current ? extraActivity(round) : undefined;
        const message = current ? progressMessage(round) : task?.message && tr(task.message);
        const session = worker.sessionId;
        const offer=offerFor(record,item.taskId);
        const receipt=draftDestination(record,item.taskId);
        const uncertain=oldEvidence(task);
        return <div key={item.taskId} className="space-y-1.5 py-3">
          <div className="flex items-center gap-2 flex-wrap">
            <AgentDot agent={worker.member}/>
            {session ? <button type="button" className="font-semibold hover:underline cursor-pointer"
              aria-label={tr("打开工作会话 ") + worker.label + ' ' + item.title} onClick={()=>onOpenWork(session)}>{worker.label}</button>
              : <strong>{worker.label}</strong>}
            <span className="flex-1 min-w-0 text-[13px]">{item.title}</span>
            <span role={active ? 'status' : undefined} className={task && ['failed','blocked','waiting','interrupted'].includes(task.phase)?'text-warn':'text-ink-secondary'}>
              {current ? <Phase round={round}/> : !task ? tr("尚无任务记录") :
                phase==='draft' && task.phase==='queued' ? tr("草稿未发送") : taskLabel(task.phase)}
            </span>
          </div>
          {message && <p className="text-ink-secondary">{message}</p>}
          {round && <>
            {latest && <p className="text-ink-secondary">{latest}</p>}
            {current && <ActivityClock round={round}/>}
            {current && round.phase==='checking' && round.checkProgress && <CheckActivity progress={round.checkProgress}/>}
            {!liveRound(round) && !!round.activity.length && activityLabel(round.activity.at(-1)!)!==message &&
              <p className="text-ink-secondary truncate" title={activityLabel(round.activity.at(-1)!)}>{tr("最近活动 · ")}{activityLabel(round.activity.at(-1)!)}</p>}
            <p className="flex gap-x-2 flex-wrap items-center text-ink-muted">
              {round.head && <code title={round.head}>{round.head.slice(0,10)}</code>}
              {(!current || round.files.length>0) &&
                <span>{round.files.length===1 ? tr("1 个变更文件") : tr("{0} 个变更文件",round.files.length)}</span>}
              {(!current || uncertain || round.verification) &&
                <span className={uncertain?'text-warn':''}>{uncertain ? tr("版本未核实，检查仅供参考") : verification(round)}</span>}
              {grant.strategy && round.continuity && <span>{continuityName[round.continuity]}</span>}
              <span>{usage(round)}</span>
            </p>
          </>}
          <div className="flex flex-wrap items-center gap-1.5">
            {session && <Button size="sm" onClick={()=>onOpenWork(session)}>{tr("原会话")}<ArrowUpRight size={13}/></Button>}
            {current && task?.phase==='waiting' && round && needsHelp(round) && <Button size="sm" onClick={()=>onAssistance(round.id)}><CircleHelp size={13}/>{tr("前往协助")}</Button>}
            {round && buttons(round,item.taskId)}
            {!progress && task && active && stoppable(task) && <Button size="sm" variant="ghost" className="ml-auto"
              disabled={locked} aria-label={tr("停止 ") + item.title} onClick={()=>show({type:'stop',taskId:item.taskId})}>{tr("停止此项")}</Button>}
            {receipt?.sessionId && <Button size="sm" disabled={locked || stale}
              onClick={()=>onOpenWork(receipt.sessionId)}>{tr("打开独立草稿")} · {receipt.member}</Button>}
            {offer && <Button size="sm" disabled={stale || !!pending || !offer.members.some(m=>!m.blocked && m.fingerprint)}
              aria-label={tr("调整分工草稿")+' '+item.title}
              onClick={()=>show({type:'reassign',taskId:item.taskId,source:record})}>{tr("调整分工草稿")}</Button>}
            {task && !uncertain && canRepair(record,task) && <Button size="sm" disabled={stale || locked || repaired.includes(item.taskId)}
              onClick={()=>show({type:'repair',taskId:item.taskId})}>
              {repaired.includes(item.taskId)?tr("已生成修复草稿"):tr("起草修复")}</Button>}
          </div>
          {!uncertain && round?.canReview && previewable(round) && <InlineResults runId={round.id}/>}
        </div>;
      })}
    </div>
    {grant.combine && phase!=='draft' && <div className="border-t border-line px-4 py-3 space-y-1.5">
      <div className="flex items-center gap-2">
        <GitMerge size={14}/><strong>{tr("组合版本")}</strong>
        <span>{combination ? combinationLabel[combination.phase] : tr("未取得组合结果")}</span>
        {combination?.head && <code className="text-ink-muted" title={combination.head}>{combination.head.slice(0,10)}</code>}
      </div>
      {combination ? <>
        <p className={combination.stale || combination.phase==='conflict' ? 'text-warn':'text-ink-secondary'}>
          {verification(combination)} · {tr(combination.message)}</p>
        <div className="flex flex-wrap gap-2">{buttons(combination)}</div>
        {combination.canReview && previewable(combination) && <InlineResults runId={combination.id}/>}
      </> : <p className="text-ink-muted">{tr("个人检查不代表最终版本已通过验收。")}</p>}
    </div>}
    <footer className="px-4 py-2.5 bg-canvas border-t border-line flex flex-wrap items-center gap-2">
      {!readyForReview && !!reviewers.length && <Button size="sm" disabled={stale||locked} onClick={()=>show({type:'consult'})}>{tr("起草独立评审")}</Button>}
      {active && !progress && <Button size="sm" variant="danger" className="ml-auto" disabled={locked}
        onClick={()=>show({type:'stop'})}><Square size={11}/>{tr("停止全部")}</Button>}
      {!active && record.ended && <span className="text-ink-muted ml-auto">{tr("结束于 ")}{new Date(record.ended).toLocaleString()}</span>}
    </footer>

    {screen?.type==='evidence' && result && <Evidence result={result} close={close} title={selected?.title || tr("组合版本")}
      unconfirmed={stale || oldEvidence(target)} prompt={selected?.prompt} acceptance={plan.tasks.find(t=>t.id===taskId)?.acceptance}/>}
    {screen?.type==='reassign' && <ReassignDraft source={screen.source} current={record}
      taskId={screen.taskId} stale={stale} busy={!!pending} close={close} submit={act}/>}
    {screen?.type==='consult' && <Consult {...props} reviewers={reviewers} close={close} disabled={stale}/>}
    {(screen?.type==='stop' || screen?.type==='repair') && <GroupSurface close={close}
      title={screen.type==='repair'?tr("追加修复草稿？"):taskId?tr("停止这项任务？"):tr("停止全部协调任务？")}
      footer={<><Button variant="ghost" onClick={close}>{tr("取消")}</Button>
        <Button className="ml-auto" variant={screen.type==='repair'?'primary':'danger'} disabled={locked} onClick={()=>void confirm()}>
          {screen.type==='repair'?tr("追加并打开会话"):tr("确认停止")}
        </Button></>}>
      <strong>{selected ? selected.label + ' · ' + selected.title : grant.goal}</strong>
      {screen.type==='repair' ? <>
        {target?.round && <div className="rounded-xl bg-surface border border-line p-3 space-y-2">
          <p>{tr("本轮记录 · ")}{target.round.id} {target.round.head && ' · '+target.round.head.slice(0,10)}</p>
          <p className="text-warn">{target.round.message || target.message}</p>
          <EvidenceBrief files={target.round.files} checks={target.round.checks}/>
          {target.round.checks.filter(c=>c.state==='failed').map((c,i)=><details key={i}>
            <summary className="cursor-pointer">{tr("失败原文 · ")}{c.name}</summary>
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all select-text text-xs">{c.detail || tr("未记录详细输出")}</pre>
          </details>)}
        </div>}
        {target?.round && selected && <details>
          <summary className="cursor-pointer">{tr("查看将要追加的草稿")}</summary>
          <pre className="text-xs whitespace-pre-wrap break-all select-text max-h-40 overflow-auto">{repairBrief(target.round,selected.title)}</pre>
        </details>}
        <p>{tr("仅将修复要求追加到这项任务的原会话。不会自动发出。每项只能生成一次，可在原会话编辑后确认执行，另计调用。")}</p>
        <p className="text-xs text-ink-secondary">{tr("先复验失败项，再核对完整交付检查。")}</p>
      </> :
        <p>{taskId?tr("停止此项后，依赖它的任务可能无法继续。"):tr("将停止后续派发并请求停止在途工作。")}{tr("已执行的操作不会自动撤销，请根据实际回执核对。")}</p>}
    </GroupSurface>}
  </>;
}
