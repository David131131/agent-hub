import type {
  CoordinatedTask, CoordinationChoice, CoordinationProps, CoordinationRecord, CoordinationSetup, TaskChoice,
} from '../../shared/coordination.js';
import type { Plan } from '../../shared/types.js';
import { alertLabel, validAlert } from '../briefs/usage.js';
import { phaseName, verificationName } from '../workSessions/model.js';

export const recordLabel = {
  running:'协调中', combining:'正在组合', stopped:'已停止', interrupted:'已中断',
  failed:'协调失败', completed:'协调结束', draft:'已生成草稿',
};
export const taskLabel = { ...phaseName, queued:'等待派发', blocked:'受阻' };
export const combinationLabel = {
  checking:'检查中', pending:'待审阅', conflict:'存在冲突', failed:'组合失败', stopped:'已停止',
  published:'已采纳', discarded:'已放弃', reverted:'已撤销',
};

export function initialChoice(setup: CoordinationSetup, plan?: Plan): CoordinationChoice {
  const { tasks, afterFirst, combine, callLimit, minutes } = setup.suggested;
  return { tasks: tasks.map(({taskId,title,member,sessionId}) => ({
    taskId, title, member, ...(sessionId ? {sessionId} : {}),
  })), afterFirst: tasks.length === 2 && (!!setup.forcedSequence || afterFirst || !!plan?.tasks.some(t=>t.dependsOn.length)),
    combine: tasks.length === 2 && combine, callLimit, minutes, tokenAlert:setup.suggested.tokenAlert ?? 0 };
}

export function required(plan: Plan, choice: CoordinationChoice, task: TaskChoice) {
  return plan.tasks.some(t => t.dependsOn.includes(task.taskId) && choice.tasks.some(row => row.taskId === t.id));
}

export function draftOnly(setup: CoordinationSetup & {draftOnly?: boolean}) {
  return setup.draftOnly === true;
}

export function problem(plan: Plan, setup: CoordinationSetup, choice: CoordinationChoice) {
  if (setup.blocked && !draftOnly(setup)) return setup.blocked;
  if (!setup.revision || (!setup.base && !draftOnly(setup)) || !setup.projectKey) return '缺少项目或基线信息，请重新核对。';
  const {tasks,callLimit,minutes} = choice;
  if (plan.tasks.length > 2 || !tasks.length || tasks.length > 2) return '自动协调支持一到两项任务，请返回原计划调整。';
  if (!validAlert(choice.tokenAlert ?? 0)) return 'Token 提醒应为 0 至 10 亿的整数。';
  if (!Number.isInteger(callLimit) || callLimit < tasks.length || callLimit > 12)
    return '调用上限必须是 ' + tasks.length + ' 至 12 的整数。';
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 180) return '授权时长应为 5 至 180 分钟的整数。';
  if (tasks.length === 1 && (choice.combine || choice.afterFirst)) return '单项任务无需组合或依赖交接。';
  if (tasks.length === 2 && setup.forcedSequence && !choice.afterFirst) return setup.forcedSequence;
  const sessions = new Set<string>();
  const previous = new Set<string>();
  let index = -1;
  for (const task of tasks) {
    // The host sorts by dependency before preparing the proposed order.
    const position = setup.suggested.tasks.findIndex(t=>t.taskId===task.taskId);
    const original = plan.tasks.find(t=>t.id===task.taskId);
    if (!original || position <= index || previous.has(task.taskId)) return '任务或顺序已改变，请重新核对计划。';
    index = position;
    if (!task.title.trim() || task.title.length > 120) return '每项任务的标题应为 1 至 120 字。';
    if (original.dependsOn.some(dep => !previous.has(dep)) || (original.dependsOn.length && !choice.afterFirst))
      return '请保留原有前置任务，并按顺序执行。';
    previous.add(task.taskId);
    const member = setup.members.find(m => m.id === task.member);
    if (!member || !member.fingerprint) return '请为每项任务选择可用的负责人。';
    if (member.blocked) return member.blocked;
    if (task.liveInput && !member.liveInput) return '所选成员无法使用实时补充，请重新核对。';
    if (task.sessionId) {
      const row = setup.sessions.find(s => s.id === task.sessionId && s.member === task.member);
      if (!row) return '原会话与负责人不匹配，请重新选择。';
      if (row.blocked) return row.blocked;
      if (choice.afterFirst && previous.size === 2 && (row.lastId || row.candidateId))
        return '依赖任务需选择新会话，或没有轮次与候选的空会话。';
      if (sessions.has(row.id)) return '两项任务不能使用同一工作会话。';
      sessions.add(row.id);
    }
  }
}

export function changes(setup: CoordinationSetup, choice: CoordinationChoice) {
  const initial = initialChoice(setup);
  const result: string[] = [];
  for (const task of initial.tasks) {
    const row = choice.tasks.find(t => t.taskId === task.taskId);
    if (!row) { result.push('移除「' + task.title + '」'); continue; }
    if (row.title !== task.title) result.push('「' + task.title + '」改为「' + row.title + '」');
    if (row.member !== task.member) result.push(row.title + ' · 负责人由 ' + task.member + ' 改为 ' + row.member);
    if (row.sessionId !== task.sessionId) result.push(row.title + ' · ' + (row.sessionId ? '复用选定的工作会话' : '改为新建会话'));
    if (row.liveInput) result.push(row.title + ' · 申请本轮实时补充');
  }
  if (choice.tasks.length > 1 && choice.afterFirst !== initial.afterFirst)
    result.push(choice.afterFirst ? '改为依次执行' : '改为允许并行');
  if (choice.combine !== initial.combine) result.push(choice.combine ? '加入组合检查' : '取消组合检查');
  if ((choice.tokenAlert ?? 0) !== initial.tokenAlert)
    result.push('本次委托 · ' + alertLabel(initial.tokenAlert) + ' → ' + alertLabel(choice.tokenAlert));
  if (choice.callLimit !== initial.callLimit) result.push('调用上限由 ' + initial.callLimit + ' 改为 ' + choice.callLimit);
  if (choice.minutes !== initial.minutes) result.push('授权由 ' + initial.minutes + ' 分钟改为 ' + choice.minutes + ' 分钟');
  return result;
}

export const running = (record: CoordinationRecord) => ['running','combining'].includes(record.phase);

export function canRepair(record: CoordinationRecord, task: CoordinatedTask) {
  return !!record.ended && !running(record) && record.phase !== 'draft' && !!task.sessionId && !!task.round &&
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
export function reviewText({grant,tasks,combination,phase}: CoordinationRecord) {
  return [
    '请独立评审以下分工与检查记录，指出风险和未验证项。原项目可能尚未采纳候选，请勿假定可以读取候选内容。',
    '目标　' + grant.goal, '基线　' + (grant.base || '未记录'),
    ...grant.tasks.map(item => {
      const state = tasks.find(t => t.taskId === item.taskId);
      return item.title + ' · ' + item.label + ' · ' + (!state ? '状态未记录' :
        phase==='draft' && state.phase==='queued' ? '草稿未发送' : taskLabel[state.phase]) +
        (state?.round?.head ? ' · ' + state.round.head : '') +
        (state?.round?.verification ? ' · ' + verificationName[state.round.verification] : '');
    }),
    combination && ('组合版本　' + (combination.head || '未生成') + ' · ' +
      (combination.stale ? '已过期' : combinationLabel[combination.phase] +
        (combination.verification ? ' · ' + verificationName[combination.verification] : ''))),
  ].filter(Boolean).join('\n').slice(0,8000);
}
