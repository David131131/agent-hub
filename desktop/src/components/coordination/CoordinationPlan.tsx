import { JoinCheckNotice } from './JoinCheckNotice.js';
import { tr } from '../../i18n/index.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { FilePenLine, ListChecks, Pencil, RefreshCw, ShieldCheck, Undo2, X } from 'lucide-react';
import type { CoordinationChoice, CoordinationProps, CoordinationSetup, TaskChoice } from '../../shared/coordination';
import type { AgentId } from '../../shared/types';
import { alertLabel, alertLimit, alertNote } from '../briefs/usage';
import { Button } from '../ui/Button';
import { AgentDot } from '../ui/Icons';
import { GroupSurface } from '../workSessions/GroupSurface';
import { GoalOptions, ScopeSummary } from '../goals/GoalOptions';
import { PlanAdvice } from './LeadGuidance';
import { StrategyPicker, StrategyScope, StrategyTask, strategySession } from '../strategy/StrategyPicker';
import { combined, minimumCalls, modeLabel, oneOwner, selectStrategy, type Mode } from '../strategy/model';
import { modelLabel } from '../workSessions/model';
import { changes, draftOnly, initialChoice, manualChoice, problem, required } from './model';

type PlanProps = CoordinationProps & {
  setup: CoordinationSetup; pending: string; stale: boolean; refresh: () => void;
  submit: (type:'draft'|'start', choice: CoordinationChoice) => void;
};
const field = 'block mt-1 w-full min-w-0 rounded-lg px-2.5 py-2 bg-canvas border border-line text-ink text-[13px]';
const hint = 'text-xs text-ink-secondary leading-relaxed';
const input = 'flex items-center gap-2 cursor-pointer';
const sessionLabel = (s:CoordinationSetup['sessions'][number]) => s.title + ' · ' + s.id.slice(0,8);
function candidate(s:CoordinationSetup['sessions'][number] & {candidateHead?:string}) {
  return s.candidateId ? tr("候选 ") + s.candidateId + (s.candidateHead ? ' · ' + s.candidateHead : '') : tr("无保留候选");
}
function materials(plan: CoordinationProps['plan'], item: TaskChoice) {
  const task = plan.tasks.find(row=>row.id === item.taskId);
  return <div className="space-y-1.5 whitespace-pre-wrap select-text">
    <p>{task?.instructions || tr("未提供任务说明")}</p>
    <p><span className="text-ink-muted">{tr("验收要求　")}</span>{task?.acceptance || tr("原计划未列出验收条件")}</p>
  </div>;
}

export function CoordinationPlan({setup,plan,pending,stale,refresh,submit,onBack,preferAutonomy}:PlanProps) {
  const [choice, update] = useState(()=>initialChoice(setup,plan,preferAutonomy));
  const [screen, show] = useState<'edit'|'start'|'draft'>();
  const [original, reset] = useState(setup);
  const variants=useRef(new Map<Mode,CoordinationChoice>());
  function selectMode(mode:Mode) {
    variants.current.set(choice.strategy??'manual',choice);
    const manual=variants.current.get('manual') ?? manualChoice(setup,plan,!!preferAutonomy);
    const next=variants.current.get(mode) ?? (mode==='manual' ? manual : selectStrategy(setup,manual,mode));
    update({...next,callLimit:choice.callLimit,minutes:choice.minutes,tokenAlert:choice.tokenAlert});
  }
  const single=oneOwner(choice.strategy);
  const merged=combined(choice.strategy);
  const minimum=minimumCalls(choice);
  const busy = !!pending;
  const pair = !single && !choice.autonomy && choice.tasks.length === 2;
  // Switching to a cumulative candidate temporarily hides the old second
  // session and the parallel/combine controls. Restore only the same owner.
  const prior=useRef<CoordinationChoice | undefined>(undefined);
  function setGoal(updated:CoordinationChoice) {
    if (!choice.autonomy && updated.autonomy) prior.current=choice;
    update(updated);
  }
  function disableGoal() {
    const {autonomy,...next}=choice;
    const normal=prior.current ?? manualChoice(setup,plan);
    const tasks=next.tasks.map((task,i)=>{
      const old=normal.tasks[i];
      if (i!==1 || old?.member!==task.member || old.taskId!==task.taskId || !old.sessionId) return task;
      return {...task,sessionId:old.sessionId};
    });
    prior.current=undefined;
    update({...next,tasks,afterFirst:tasks.length>1 && normal.afterFirst,combine:tasks.length>1 && normal.combine});
  }
  const diff = changes(setup,choice,plan,preferAutonomy);
  const issue = problem(plan,setup,choice);
  const budget = setup.remaining != null && setup.remaining < minimum;
  const checklist=choice.strategy==='parallel' && setup.joinCheck ? <JoinCheckNotice check={setup.joinCheck}/> : null;
  const dependency = pair && !checklist && (setup.forcedSequence || (plan.tasks.some(t=>t.dependsOn.length) ? tr("原计划包含前置任务") : ''));
  const blocked = busy || stale || !!issue;
  const noStart = budget || draftOnly(setup);
  const close = () => show(undefined);
  useLayoutEffect(() => {
    close();
    // Retain user edits, but never transfer a stale confirmation to another preflight.
    if (original !== setup) {
      variants.current.clear();
      prior.current=undefined;
      if (!setup.strategy && choice.strategy) update(manualChoice(setup,plan,preferAutonomy));
      else if (!changes(original,choice,plan,preferAutonomy).length) update(initialChoice(setup,plan,preferAutonomy));
      reset(setup);
    }
  }, [setup,stale]);
  function edit(task: TaskChoice, change: Partial<TaskChoice>) {
    update({...choice,tasks:choice.tasks.map(t=>t.taskId === task.taskId ? {...t,...change} : t)});
  }
  function send(type:'start'|'draft') {
    if (blocked || (noStart && type==='start')) return;
    close();
    submit(type,{...choice,tasks:choice.tasks.map(({taskId,title,member,sessionId,liveInput})=>({
      taskId,title:title.trim(),member,...(sessionId?{sessionId}:{}),...(liveInput?{liveInput:true}:{}),
    }))});
  }
  const calls = <span className="tabular-nums">
    {minimum===1 ? tr("预计至少新增 1 次调用 · 上限 {0} 次",choice.callLimit || tr("待填"))
      : tr("预计至少新增 {0} 次调用 · 上限 {1} 次",minimum,choice.callLimit || tr("待填"))}
    {setup.remaining != null && tr(" · 今日剩余 {0} 次",setup.remaining)}
    <span className="text-ink-muted">{tr(" · Token 用量暂无法可靠预测")}</span>
  </span>;
  const strategy = choice.strategy ? modeLabel(choice.strategy) : choice.autonomy ? tr("持续开发 · {0} 个阶段",choice.tasks.length) : !pair ? tr("单人执行") : (choice.afterFirst ? tr("依次执行") : tr("允许并行")) + (choice.combine ? tr(" · 组合检查") : tr(" · 分别审阅"));
  const rows = choice.tasks.map((task,i)=>{
    const acceptance = setup.advice?.criteria.find(c=>c.taskId===task.taskId)?.acceptance ||
      plan.tasks.find(t=>t.id===task.taskId)?.acceptance;
    const member = setup.members.find(m=>m.id===task.member);
    const session = setup.sessions.find(s=>s.id===task.sessionId && s.member===task.member);
    const suggested = setup.suggested.tasks.find(t=>t.taskId===task.taskId);
    if (single) return <StrategyTask key={task.taskId} task={task} index={i} acceptance={acceptance}
      session={strategySession(choice,i) ?? (session ? sessionLabel(session) : tr("新建独立工作会话"))}>
      {materials(plan,task)}
    </StrategyTask>;
    const reason = suggested?.member===task.member ? setup.reasons[task.taskId] : tr("已手动指定负责人");
    return <div key={task.taskId} className="py-2.5 space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="rounded-md bg-hover px-1.5 text-ink-secondary">{i+1}</span>
        <strong className="flex-1 min-w-0 text-[13px]">{task.title || tr("待填写标题")}</strong>
        <span className="inline-flex gap-1.5 items-center max-w-[45%] text-ink-secondary">
          {member && <AgentDot agent={member.id}/>}<span className="truncate">{member?.label || task.member}</span>
        </span>
      </div>
      <div className={hint}>
        <p>{reason ? tr(reason) : tr("分工理由未提供")}</p>
        {(setup.advice || setup.strategy) && <p className="whitespace-pre-wrap select-text"><span className="text-ink-muted">{tr("验收")} · </span>
          {acceptance || tr("原计划未列出验收条件")}</p>}
      </div>
      <details className={hint}>
        <summary className="cursor-pointer hover:text-ink">
          {task.sessionId ? (session ? tr("复用 ") + sessionLabel(session) : tr("工作会话已变化")) :
            choice.autonomy && i>0 ? tr("新建会话，从上一阶段的候选版本继续。") : tr("新建独立工作会话")}
          {task.liveInput && tr(" · 申请实时补充")} · {tr("任务范围与验收条件")}
        </summary>
        <div className="mt-2 bg-hover p-2.5 rounded-xl">{materials(plan,task)}</div>
      </details>
    </div>;
  });
  return <>
    <header className="flex gap-2 items-start px-4 pt-3">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-ink-secondary"><ListChecks size={14}/>{choice.strategy ? tr("Lead 协调") : tr("Lead 协调计划 · ")+strategy}</p>
        <h4 className="mt-1 font-semibold text-[14px]">{plan.goal || plan.summary}</h4>
        {plan.summary && plan.summary!==plan.goal && (choice.strategy ?
          <details className="text-ink-secondary mt-1"><summary className="cursor-pointer">{tr('查看最初的规划说明')}</summary>
            <p className="select-text">{plan.summary}</p></details> : <p className="text-ink-secondary mt-1">{plan.summary}</p>)}
      </div>
      <Button variant="ghost" size="sm" disabled={busy} aria-label={tr("重新检查协调条件")} onClick={refresh}><RefreshCw size={14}/></Button>
    </header>
    <StrategyPicker setup={setup} plan={plan} choice={choice} select={selectMode} change={update}
      disabled={busy||stale} issue={issue} muted={noStart||stale}/>
    {(!choice.strategy || choice.strategy==='continue') && <GoalOptions choice={choice} setup={setup} change={setGoal} disable={disableGoal}
      fixed={plan.tasks.length>2} disabled={busy||stale}/>}
    <PlanAdvice setup={setup} choice={choice}/>
    <div className="px-4 divide-y divide-line">{rows}</div>
    {checklist}
    <div className="px-4 pb-3 space-y-1 text-ink-secondary">
      <p>{calls} · {choice.minutes || tr("待填")}{tr(" 分钟 · ")}{alertLabel(choice.tokenAlert)}</p>
      <p>{tr("工作副本隔离 · ")}{tr(setup.permission)}{tr("。追加、协助和 Hub 工具的模型请求也计入上限。")}</p>
      {!!diff.length && <details>
        <summary className="cursor-pointer text-ink">{tr("已调整 ")}{diff.length}{tr(" 项")}</summary>
        {diff.map((line,i)=><p key={i}>{line}</p>)}
      </details>}
      {issue && <p role="alert" className="text-warn">{issue}</p>}
      {draftOnly(setup) && <p role="status" className="text-warn">{setup.blocked || tr("暂时只能保存草稿。")}</p>}
      {budget && !issue && <p role="status" className="text-warn">{tr("今日剩余额度不足，可仅生成草稿。")}</p>}
    </div>
    <footer className="px-3 py-2.5 bg-canvas border-t border-line flex flex-wrap gap-2 items-center">
      <Button size="sm" variant="ghost" disabled={busy} onClick={onBack}>{tr("返回原计划")}</Button>
      <Button size="sm" variant="ghost" disabled={busy || stale} onClick={()=>show('edit')}><Pencil size={13}/>{tr("调整分工")}</Button>
      <Button size="sm" disabled={blocked} className="ml-auto" onClick={()=>show('draft')}><FilePenLine size={13}/>{tr("仅生成草稿")}</Button>
      <Button size="sm" variant="primary" disabled={blocked || noStart} onClick={()=>show('start')}>
        <ShieldCheck size={14}/>{busy ? tr("核对中…") : tr("核对授权")}
      </Button>
    </footer>

    {screen==='edit' && <GroupSurface title={tr("调整分工")} close={close} footer={<>
      <Button size="sm" variant="ghost" onClick={()=>{variants.current.clear();prior.current=undefined;update(initialChoice(setup,plan,preferAutonomy));}}><Undo2 size={14}/>{tr("恢复建议")}</Button>
      <Button className="ml-auto" variant="primary" onClick={close}>{tr("返回计划")}</Button>
    </>}>
      <p className={hint}>{tr("调整仅保留在此计划中。更换负责人后，请重新选择会话。未确认前不会派发。")}</p>
      {single && <p>{modeLabel(choice.strategy!)} · {setup.members.find(m=>m.id===choice.tasks[0]?.member)?.label}</p>}
      {choice.tasks.map((task,index)=>{
        const member = setup.members.find(m=>m.id===task.member);
        const sessions = setup.sessions.filter(s=>s.member===task.member);
        const selected = sessions.find(s=>s.id===task.sessionId);
        const needed = required(plan,choice,task);
        return <fieldset key={task.taskId} className="min-w-0 space-y-3 p-3 rounded-xl bg-surface border border-line">
          <div className="flex items-center justify-between">
            <strong>{tr("任务 ")}{index + 1}</strong>
            {!choice.strategy && choice.tasks.length>1 && <Button size="sm" variant="ghost" disabled={needed} title={needed?tr("其他任务依赖此项"):undefined}
              aria-label={tr("移除任务 ") + (index+1)} onClick={()=>update({...choice,tasks:choice.tasks.filter(t=>t!==task),combine:false,afterFirst:!!choice.autonomy && choice.tasks.length>2})}>
              <X size={13}/>{tr("移除")}</Button>}
          </div>
          <label className="block">{tr("标题")}<input aria-label={tr("任务标题 ") + (index+1)} maxLength={120} className={field} value={task.title}
            onChange={e=>edit(task,{title:e.target.value})}/></label>
          {!single && <label className="block">{tr("负责人")}<select aria-label={tr("负责人 ") + (index+1)} className={field} value={task.member}
            onChange={e=>edit(task,{member:e.target.value as AgentId,sessionId:undefined,liveInput:undefined})}>
            {!member && <option value={task.member} disabled>{tr("请重新选择负责人")}</option>}
            {setup.members.map(m=><option key={m.id} value={m.id} disabled={!!m.blocked}>
              {m.label} · {m.id}{m.blocked && ' · '+m.blocked}</option>)}
          </select></label>}
          {single && index>0 ? <p className={hint}>{strategySession(choice,index)}</p> :
            choice.autonomy && index>0 ?
            <p className={hint}>{tr("新建会话，从上一阶段的候选版本继续。")}</p> :
            <label className="block">{tr("工作会话")}<select aria-label={tr("工作会话 ") + (index+1)} className={field} value={task.sessionId ?? ''}
            onChange={e=>edit(task,{sessionId:e.target.value || undefined})}>
            <option value="">{tr("新建独立工作会话")}</option>
            {task.sessionId && !selected && <option disabled value={task.sessionId}>{tr("原会话已失效")}</option>}
            {sessions.map(s=>{
              const taken = choice.tasks.some(t=>t!==task && t.sessionId===s.id);
              const occupied = index === 1 && choice.afterFirst && !!(s.lastId || s.candidateId);
              return <option key={s.id} disabled={!!s.blocked || taken || occupied} value={s.id}>{sessionLabel(s)}
                {taken ? tr(" · 已选用") : occupied ? tr(" · 依赖任务需要空会话") : s.blocked ? ' · ' + s.blocked : ''}</option>;
            })}
          </select></label>}
          {selected && <p className={hint}>{tr("沿用原会话上下文 · ")}{selected.lastId ? tr("上轮 ") + selected.lastId : tr("暂无历史轮次")}
            {' · ' + candidate(selected)}</p>}
          {(!merged || !index) && member?.liveInput && <label className={input}><input type="checkbox" checked={!!task.liveInput}
            aria-label={tr("实时补充 ") + (index+1)} onChange={e=>edit(task,{liveInput:e.target.checked || undefined})}/>
            {tr("本轮允许实时补充，另需确认并可能计量")}</label>}
          <details className={hint}><summary className="cursor-pointer">{tr("原任务说明与验收")}</summary>{materials(plan,task)}</details>
        </fieldset>;
      })}
      {checklist}
      {pair && <div className="space-y-2">
        {!choice.strategy && <label className={input}><input type="checkbox" disabled={!!dependency} checked={choice.afterFirst}
          onChange={e=>update({...choice,afterFirst:e.target.checked})}/>{tr("第二项等待第一项产出新候选")}</label>}
        {dependency && <p className="text-xs text-warn">{tr(dependency)}</p>}
        <label className={input}><input type="checkbox" checked={choice.combine} disabled={!!checklist}
          onChange={e=>update({...choice,combine:e.target.checked})}/>{tr("组合两个候选并检查")}</label>
      </div>}
      <div className="grid grid-cols-2 gap-3">
        <label>{tr("调用上限")}<input type="number" min={minimum} max={12} className={field} aria-label={tr("调用上限")}
          value={choice.callLimit || ''} onChange={e=>update({...choice,callLimit:Number(e.target.value)})}/></label>
        <label>{tr("授权时长（分钟）")}<input type="number" min={5} max={180} className={field} aria-label={tr("授权分钟")}
          value={choice.minutes || ''} onChange={e=>update({...choice,minutes:Number(e.target.value)})}/></label>
      </div>
      <label className="block">{tr("本次委托 Token 提醒")}
        <input type="number" aria-label={tr("本次委托 Token 提醒")} className={field} min={0} max={alertLimit}
          value={choice.tokenAlert || ''} placeholder={tr("留空或填 0 关闭")}
          onChange={e=>update({...choice,tokenAlert:Number(e.target.value)})}/>
        <span className={hint}>{tr(alertNote)}</span>
      </label>
      {issue && <p role="alert" className="text-warn">{issue}</p>}
    </GroupSurface>}

    {(screen==='start' || screen==='draft') && <GroupSurface
      title={screen==='draft'?tr("核对分工草稿"):tr("核对本次授权")} close={close} footer={<>
        <Button variant="ghost" onClick={close}>{tr("取消")}</Button>
        <Button variant="primary" className="ml-auto" disabled={blocked || (screen==='start' && noStart)}
          onClick={()=>send(screen)}>{screen==='start'?tr("按此计划协调"):tr("确认生成草稿")}</Button>
      </>}>
      <h3 className="font-semibold">{plan.goal}</h3>
      {checklist}
      <PlanAdvice setup={setup} choice={choice}/>
      <div className="rounded-xl border border-line p-3 bg-surface space-y-1 text-xs">
        {setup.base ? <p>{setup.ref || tr("当前分支")} · <code className="select-text">{setup.base}</code></p>
          : <p className="text-warn">{tr("未取得项目基线，仅保存草稿。")}</p>}
        <p>{strategy} · {tr(setup.permission)}</p>
        <StrategyScope choice={choice} setup={setup}/>
        {choice.autonomy && screen==='start' && <ScopeSummary fixedOwner={choice.strategy==='continue'} policy={choice.autonomy} members={setup.members}/>}
        {screen==='draft' ? <p>{tr("只将分工放入对应会话，保留已有草稿。不会发送或调用模型。")}</p> :
          <><p>{calls}{tr(" · 授权 ")}{choice.minutes}{tr(" 分钟")}</p>
            <p>{alertLabel(choice.tokenAlert)}{choice.tokenAlert ? ' '+tr(alertNote) : ''}</p>
            <p>{tr("所选成员可读取项目，相关内容可能发送至其服务。不会自动采纳。")}</p>
            <p>{tr("授权仅限以下分工和项目基线。追加、协助和 Hub 工具的模型请求也计入上限。额外权限、登录及采纳仍需另行确认。")}</p></>}
      </div>
      {!!diff.length && <div className={hint}><strong>{tr("与建议相比")}</strong>{diff.map((line,i)=><p key={i}>{line}</p>)}</div>}
      {choice.tasks.map((task,index)=>{
        const member = setup.members.find(m=>m.id===task.member);
        const session = setup.sessions.find(s=>s.id===task.sessionId);
        return <div key={task.taskId} className="space-y-2">
          <strong>{task.title}</strong>
          <p>{member?.label} · {task.member} · {single && index>0 ? strategySession(choice,index) : session ? sessionLabel(session) :
            choice.autonomy && index>0 && screen==='start' ? tr("新建会话，从上一阶段的候选版本继续。") : tr("新建独立工作会话")}</p>
          {member && setup.strategy && (!single || !index) && <p className={hint}>{modelLabel(member)}</p>}
          {session && <p className={hint}>{tr("将复用已有上下文。上轮 ")}{session.lastId ?? tr("无")} · {candidate(session)}</p>}
          {task.liveInput && screen==='start' && <p>{tr("本轮申请实时补充，实际可用性取决于原生成员。")}</p>}
          <div className={hint}>{materials(plan,task)}</div>
        </div>;
      })}
    </GroupSurface>}
  </>;
}
