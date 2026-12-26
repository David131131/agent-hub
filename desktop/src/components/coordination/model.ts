import { tr } from '../../i18n/index.js';
import type {
  CoordinatedTask, CoordinationChoice, CoordinationProps, CoordinationRecord, CoordinationSetup, TaskChoice,
} from '../../shared/coordination.js';
import type { Plan } from '../../shared/types.js';
import { alertLabel, validAlert } from '../briefs/usage.js';
import { phaseName, verificationName } from '../workSessions/model.js';
import { combined, minimumCalls, modeLabel, oneOwner, recommend, strategyIssue } from '../strategy/model.js';
import { enableGoal, policyIssue, workingMember } from '../goals/policy.js';
import { oldEvidence } from './guidance.js';

export const recordLabel = {
  get running() { return tr("协调中"); }, get combining() { return tr("正在组合"); }, get stopped() { return tr("已停止"); }, get interrupted() { return tr("已中断"); },
  get failed() { return tr("协调失败"); }, get completed() { return tr("协调结束"); }, get draft() { return tr("已生成草稿"); },
};
export const taskLabel = (phase: CoordinatedTask['phase']) =>
  phase==='queued' ? tr("等待派发") : phase==='blocked' ? tr("受阻") : phaseName[phase];
export const combinationLabel = {
  get checking() { return tr("检查中"); }, get pending() { return tr("待审阅"); }, get conflict() { return tr("存在冲突"); }, get failed() { return tr("组合失败"); }, get stopped() { return tr("已停止"); },
  get published() { return tr("已采纳"); }, get discarded() { return tr("已放弃"); }, get reverted() { return tr("已撤销"); },
};

export function initialChoice(setup:CoordinationSetup, plan?:Plan, preferAutonomy=false) {
  return recommend(setup,plan,manualChoice(setup,plan,preferAutonomy),preferAutonomy);
}

export function manualChoice(setup: CoordinationSetup, plan?: Plan, preferAutonomy=false): CoordinationChoice {
  const { tasks, afterFirst, combine, callLimit, minutes } = setup.suggested;
  const choice = { tasks: tasks.map(({taskId,title,member,sessionId}) => ({
    taskId, title, member, ...(sessionId ? {sessionId} : {}),
  })), afterFirst: tasks.length === 2 && (!!setup.forcedSequence || afterFirst || !!plan?.tasks.some(t=>t.dependsOn.length)),
    combine: tasks.length === 2 && combine, callLimit, minutes, tokenAlert:setup.suggested.tokenAlert ?? 0 };
  return preferAutonomy || (plan?.tasks.length ?? tasks.length)>2 ? enableGoal(choice) : choice;
}

export function required(plan: Plan, choice: CoordinationChoice, task: TaskChoice) {
  return plan.tasks.some(t => t.dependsOn.includes(task.taskId) && choice.tasks.some(row => row.taskId === t.id));
}

export function draftOnly(setup: CoordinationSetup & {draftOnly?: boolean}) {
  return setup.draftOnly === true;
}

export function problem(plan: Plan, setup: CoordinationSetup, choice: CoordinationChoice) {
  if (setup.blocked && !draftOnly(setup)) return setup.blocked;
  if (!setup.revision || (!setup.base && !draftOnly(setup)) || !setup.projectKey) return tr("缺少项目或基线信息，请重新核对。");
  const {tasks,callLimit,minutes} = choice;
  const invalid=strategyIssue(plan,setup,choice);
  if (invalid) return invalid;
  const merged=combined(choice.strategy);
  const join=choice.strategy==='parallel' && setup.joinCheck;
  const minimum=minimumCalls(choice);
  if (choice.autonomy) {
    if (plan.tasks.length>8 || !tasks.length || tasks.length>8) return tr("持续开发支持 1 至 8 个阶段。");
    const issue=policyIssue(setup,choice);
    if (issue) return issue;
  } else if (!merged && !join && (plan.tasks.length > 2 || !tasks.length || tasks.length > 2)) return tr("自动协调支持一到两项任务，请返回原计划调整。");
  if (!validAlert(choice.tokenAlert ?? 0)) return tr("Token 提醒应为 0 至 10 亿的整数。");
  if (!Number.isInteger(callLimit) || callLimit < minimum || callLimit > 12)
    return tr("调用上限必须是 ") + minimum + tr(" 至 12 的整数。");
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 180) return tr("授权时长应为 5 至 180 分钟的整数。");
  if (tasks.length === 1 && (choice.combine || choice.afterFirst)) return tr("单项任务无需组合或依赖交接。");
  if (!merged && !join && tasks.length === 2 && setup.forcedSequence && !choice.afterFirst) return setup.forcedSequence;
  const sessions = new Set<string>();
  const previous = new Set<string>();
  let index = -1;
  for (const task of tasks) {
    // The host sorts by dependency before preparing the proposed order.
    const position = setup.suggested.tasks.findIndex(t=>t.taskId===task.taskId);
    const original = plan.tasks.find(t=>t.id===task.taskId);
    if (!original || position <= index || previous.has(task.taskId)) return tr("任务或顺序已改变，请重新核对计划。");
    index = position;
    if (!task.title.trim() || task.title.length > 120) return tr("每项任务的标题应为 1 至 120 字。");
    if (original.dependsOn.some(dep => !previous.has(dep)) || (!merged && original.dependsOn.length && !choice.afterFirst))
      return tr("请保留原有前置任务，并按顺序执行。");
    previous.add(task.taskId);
    const member = setup.members.find(m => m.id === task.member);
    if (!member || !member.fingerprint) return tr("请为每项任务选择可用的负责人。");
    if (member.blocked) return member.blocked;
    if (task.liveInput && !member.liveInput) return tr("所选成员无法使用实时补充，请重新核对。");
    if (task.sessionId) {
      const row = setup.sessions.find(s => s.id === task.sessionId && s.member === task.member);
      if (!row) return tr("原会话与负责人不匹配，请重新选择。");
      if (row.blocked) return row.blocked;
      if (choice.afterFirst && previous.size === 2 && (row.lastId || row.candidateId))
        return tr("依赖任务需选择新会话，或没有轮次与候选的空会话。");
      if (sessions.has(row.id)) return tr("两项任务不能使用同一工作会话。");
      sessions.add(row.id);
    }
  }
}

export function changes(setup: CoordinationSetup, choice: CoordinationChoice, plan?:Plan, preferAutonomy=false) {
  const initial = initialChoice(setup,plan,preferAutonomy);
  const result: string[] = [];
  if (choice.strategy!==initial.strategy) result.push(modeLabel(initial.strategy??'manual')+' → '+modeLabel(choice.strategy??'manual'));
  if (JSON.stringify(choice.autonomy)!==JSON.stringify(initial.autonomy))
    result.push(choice.autonomy?tr("已设置持续开发授权范围"):tr("已关闭持续开发"));
  for (const task of initial.tasks) {
    const row = choice.tasks.find(t => t.taskId === task.taskId);
    if (!row && choice.strategy==='parallel' && setup.joinCheck?.taskId===task.taskId) {
      result.push(tr("组合验收清单")+' · '+task.title);
      continue;
    }
    if (!row) { result.push(tr("移除「") + task.title + '」'); continue; }
    if (row.title !== task.title) result.push('「' + task.title + tr("」改为「") + row.title + '」');
    if (row.member !== task.member) result.push(row.title + tr(" · 负责人由 ") + task.member + tr(" 改为 ") + row.member);
    if (row.sessionId !== task.sessionId && (!oneOwner(choice.strategy) || row===choice.tasks[0]))
      result.push(row.title + ' · ' + (row.sessionId ? tr("复用选定的工作会话") : tr("改为新建会话")));
    if (row.liveInput) result.push(row.title + tr(" · 申请本轮实时补充"));
  }
  if (!combined(choice.strategy) && choice.tasks.length > 1 && choice.afterFirst !== initial.afterFirst)
    result.push(choice.afterFirst ? tr("改为依次执行") : tr("改为允许并行"));
  if (choice.combine !== initial.combine) result.push(choice.combine ? tr("加入组合检查") : tr("取消组合检查"));
  if ((choice.tokenAlert ?? 0) !== initial.tokenAlert)
    result.push(tr("本次委托 · ") + alertLabel(initial.tokenAlert) + ' → ' + alertLabel(choice.tokenAlert));
  if (choice.callLimit !== initial.callLimit) result.push(tr("调用上限由 ") + initial.callLimit + tr(" 改为 ") + choice.callLimit);
  if (choice.minutes !== initial.minutes) result.push(tr("授权由 ") + initial.minutes + tr(" 分钟改为 ") + choice.minutes + tr(" 分钟"));
  return result;
}

export const running = (record: CoordinationRecord) => ['running','combining'].includes(record.phase);

export function canRepair(record: CoordinationRecord, task: CoordinatedTask) {
  return !task.reassigned && !task.round?.guidance?.some(g=>g.status==='unknown'||g.status==='sending') &&
    !!record.ended && !running(record) && record.phase !== 'draft' && !!task.sessionId && !!task.round &&
    (task.round.phase === 'failed' || task.round.verification === 'failed');
}

export function matchesRecord(record: CoordinationRecord, props: Pick<CoordinationProps,'messageId'|'conversationId'>,
  id?: string, projectKey?: string) {
  const {grant} = record;
  return !!grant.id && !!grant.projectKey && grant.messageId === props.messageId &&
    grant.conversationId === props.conversationId && (!id || grant.id === id) &&
    (!projectKey || grant.projectKey === projectKey);
}

// A reviewer has no access to a private transcript or an isolated candidate by default.
export function reviewText(record: CoordinationRecord) {
  const {grant,tasks,combination,phase}=record;
  return [
    tr("请独立评审以下分工与检查记录，指出风险和未验证项。原项目可能尚未采纳候选，请勿假定可以读取候选内容。"),
    tr("目标　") + grant.goal, tr("基线　") + (grant.base || tr("未记录")),
    ...grant.tasks.map(item => {
      const state = tasks.find(t => t.taskId === item.taskId);
      return item.title + ' · ' + workingMember(record,item).label + ' · ' + (!state ? tr("状态未记录") :
        phase==='draft' && state.phase==='queued' ? tr("草稿未发送") : taskLabel(state.phase)) +
        (state?.round?.head ? ' · ' + state.round.head : '') +
        (oldEvidence(state) ? ' · ' + tr("版本未核实，检查仅供参考") :
          state?.round?.verification ? ' · ' + verificationName[state.round.verification] : '');
    }),
    ...(grant.strategy==='review' ? grant.tasks.filter(task=>task.acceptance?.trim()).map(task=>
      task.title+' · '+tr("验收")+' · '+task.acceptance!.trim()) : []),
    combination && (tr("组合版本　") + (combination.head || tr("未生成")) + ' · ' +
      (combination.stale ? tr("已过期") : combinationLabel[combination.phase] +
        (combination.verification ? ' · ' + verificationName[combination.verification] : ''))),
  ].filter(Boolean).join('\n').slice(0,8000);
}
