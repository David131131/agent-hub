import { tr } from '../../i18n/index.js';
import type {
  CoordinationChoice, CoordinationSetup, LeadStrategy, StrategyAdvice, TaskChoice,
} from '../../shared/coordination.js';
import type { Plan, AgentId } from '../../shared/types.js';
import type { WorkMember } from '../../shared/workSessions.js';
import { enableGoal } from '../goals/policy.js';

export type Mode = LeadStrategy | 'manual';

export const modeLabel=(mode:Mode)=>({
  solo:tr("单人完成"),continue:tr("单人持续开发"),review:tr("主力开发＋独立复核"),
  parallel:tr("多人并行开发"),manual:tr("手动分工"),
})[mode];

export const rationale=(reason:StrategyAdvice['reason'])=>({
  one:tr("需求集中，一位成员即可完成，减少交接。"),
  linked:tr("任务共享文件或前后依赖，交给同一成员可保留上下文。"),
  supporting:tr("测试和使用说明服务于同一项交付，可与实现合成一次请求。"),
  independent:tr("两项任务可以独立推进，分别检查后再审阅。"),
  review:tr("由一位成员完成开发，再请另一位成员独立复核。"),
  assigned:tr("沿用计划中指定的成员与分工。"),
  uncertain:tr("现有信息不足以确定最佳分工，请核对任务与负责人。"),
})[reason];

export const description=(mode:Mode)=>({
  solo:tr("全部任务合成一次开发请求，保留每项要求与验收条件。"),
  review:tr("开发合成一次请求。完成后可起草独立复核，发送需另行确认并计量。"),
  continue:tr("同一成员在同一工作会话中分阶段推进，禁止自动换人。原生续接以每轮回执为准。"),
  parallel:tr("两项任务各用一个工作会话，按可用名额启动。"),
  manual:tr("自行指定每项任务的成员、会话和执行顺序。"),
})[mode];

export const combined=(s?:LeadStrategy)=>s==='solo'||s==='review';
export const oneOwner=(s?:LeadStrategy)=>combined(s)||s==='continue';
export const minimumCalls=(choice:CoordinationChoice)=>combined(choice.strategy)?1:choice.tasks.length;

export function eligible(member:WorkMember, mode:Mode) {
  return !!member.fingerprint && !member.blocked &&
    (mode!=='continue' || (member.engine==='native' && member.resume==='native'));
}

export function unavailable(setup:CoordinationSetup, plan:Plan | undefined, mode:Mode) {
  if (mode==='manual') return;
  if (!setup.strategy) return tr("策略建议已失效，请切回手动分工。");
  if (mode==='parallel' && !setup.joinCheck && (setup.suggested.tasks.length!==2 || setup.forcedSequence ||
    plan?.tasks.some(t=>t.dependsOn.length))) return tr("仅两项互不依赖的任务可并行。");
  if (mode==='parallel' && new Set(setup.members.filter(m=>eligible(m,mode)).map(m=>m.id)).size<2)
    return tr("并行需要两位不同的可用成员。");
  if (!setup.members.some(m=>eligible(m,mode))) return mode==='continue' ?
    tr("没有可原生续接的可用成员。") : tr("请为每项任务选择可用的负责人。");
}

function assign(task:TaskChoice,member:AgentId):TaskChoice {
  if (task.member===member) return task;
  const { taskId,title }=task;
  return {taskId,title,member};
}

export function assignOwner(choice:CoordinationChoice, member:AgentId) {
  return {...choice,tasks:choice.tasks.map(t=>assign(t,member))};
}

// Rebuild from the full proposal. A reduced manual plan must never turn a
// strategy into a partial grant. Preserve matching titles and explicit limits.
export function selectStrategy(setup:CoordinationSetup, base:CoordinationChoice, strategy:LeadStrategy):CoordinationChoice {
  const join=strategy==='parallel' && setup.joinCheck;
  const selected=join?setup.suggested.tasks.slice(0,2):setup.suggested.tasks;
  const rows=selected.map(t=>{
    const old=base.tasks.find(row=>row.taskId===t.taskId);
    return old ?? {taskId:t.taskId,title:t.title,member:t.member};
  });
  const { minutes,callLimit,tokenAlert }=base;
  const choice:CoordinationChoice={
    strategy,tasks:rows,afterFirst:false,combine:false,minutes,callLimit,tokenAlert,
  };
  if (strategy==='parallel') return {...choice,combine:!!join||(base.autonomy?setup.suggested.combine:base.combine)};
  const proposed=setup.strategy?.primary;
  const available=setup.members.filter(m=>eligible(m,strategy));
  const owner=available.find(m=>m.id===proposed) ?? available.find(m=>m.id===rows[0]?.member) ?? available[0];
  choice.tasks=rows.map((row,i)=>{
    const task=owner?assign(row,owner.id):row;
    if (!i) return task;
    const {sessionId,liveInput,...rest}=task;
    return strategy==='continue' && liveInput ? {...rest,liveInput} : rest;
  });
  if (strategy!=='continue') return choice;
  const goal=enableGoal(choice);
  if (base.autonomy) goal.autonomy={...base.autonomy,handoffs:0,backups:[]};
  return goal;
}

export function recommend(setup:CoordinationSetup, plan:Plan|undefined, manual:CoordinationChoice, prefer:boolean) {
  if (!setup.strategy || setup.strategy.reason==='assigned') return manual;
  if (prefer && new Set(manual.tasks.map(t=>t.member)).size>1) return manual;
  const mode=prefer?'continue':setup.strategy.recommended;
  if (mode==='manual'||unavailable(setup,plan,mode)) return manual;
  return selectStrategy(setup,manual,mode);
}

export function strategyIssue(plan:Plan, setup:CoordinationSetup, choice:CoordinationChoice) {
  const {strategy,tasks,autonomy}=choice;
  if (!strategy) return;
  const issue=unavailable(setup,plan,strategy);
  if (issue) return issue;
  const join=strategy==='parallel' && setup.joinCheck;
  const expected=join?2:plan.tasks.length;
  if (join && (!choice.combine || plan.tasks.length!==3 || setup.suggested.tasks[2]?.taskId!==join.taskId ||
      !plan.tasks.some(t=>t.id===join.taskId))) return tr("组合验收条件已变化，请重新核对计划。");
  if (!tasks.length || tasks.length!==expected || plan.tasks.length!==setup.suggested.tasks.length ||
      tasks.some((t,i)=>t.taskId!==setup.suggested.tasks[i].taskId))
    return tr("此策略须按原顺序包含所有任务。请重新核对计划。");
  if (strategy==='parallel') {
    if (tasks[0].member===tasks[1].member) return tr("并行需要两位不同的可用成员。");
    if (autonomy || choice.afterFirst) return tr("并行任务不能等待前一阶段或启用持续开发。");
    return;
  }
  if (tasks.some(t=>t.member!==tasks[0].member) || choice.combine || tasks.slice(1).some(t=>t.sessionId))
    return tr("所有任务必须由同一成员负责，只有首项可指定会话。");
  if (strategy==='continue') {
    const owner=setup.members.find(m=>m.id===tasks[0].member);
    if (!owner || !eligible(owner,strategy)) return tr("请指定支持原生续接的成员。");
    if (!autonomy || autonomy.handoffs || autonomy.backups.length) return tr("单人持续开发不允许自动换人。");
  } else if (autonomy || choice.afterFirst || tasks.slice(1).some(t=>t.liveInput)) {
    return tr("合并开发只可在首项申请实时补充，不能另行派发阶段。");
  }
}
