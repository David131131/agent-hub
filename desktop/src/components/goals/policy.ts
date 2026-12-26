import { tr } from '../../i18n/index.js';
import type { CoordinationChoice, CoordinationSetup, CoordinationRecord, TaskGrant } from '../../shared/coordination.js';
import type { GoalPolicy, GoalProgress, GoalAction } from '../../shared/goals.js';

export function enableGoal(choice: CoordinationChoice): CoordinationChoice {
  return { ...choice, afterFirst:choice.tasks.length>1, combine:false,
    autonomy:choice.autonomy ?? { mode:'smart', repairs:1, adjustments:1, handoffs:0, backups:[] },
    tasks:choice.tasks.map((task,i)=>{
      if (!i || !task.sessionId) return task;
      const { sessionId, ...fresh }=task;
      return fresh;
    }) };
}

export function policyIssue(setup: CoordinationSetup, choice: CoordinationChoice) {
  const p=choice.autonomy;
  if (!p) return;
  if (choice.combine || choice.afterFirst!==(choice.tasks.length>1) || choice.tasks.slice(1).some(t=>t.sessionId))
    return tr("请按阶段依次执行。只有第一阶段可复用工作会话。");
  const within=(n:number,limit:number)=>Number.isInteger(n) && n>=0 && n<=limit;
  if (!['confirm','smart','auto'].includes(p.mode) || !within(p.repairs,2) || !within(p.adjustments,3) ||
    !within(p.handoffs,1) || p.backups.length>3 || new Set(p.backups).size!==p.backups.length)
    return tr("请核对自动操作范围和次数上限。");
  if (p.handoffs && !p.backups.length) return tr("允许交接时，请明确选择可接手的成员。");
  if (p.backups.some(id=>!p.handoffs || !setup.members.some(m=>m.id===id && !m.blocked && m.fingerprint)))
    return tr("接手成员已不可用，请重新选择。");
}

export const modeName=(mode:GoalPolicy['mode'])=>({
  confirm:tr("逐步确认"),smart:tr("智能推进"),auto:tr("授权内自主"),
})[mode];

export function scope(mode:GoalPolicy['mode']) {
  return {
    confirm:tr("下一阶段、修复和改派都先征求你的确认。"),
    smart:tr("按上限自动推进和修复。允许改派时需确认，检查不完整时会暂停。"),
    auto:tr("在所设上限内自动推进、修复和交接。未配置或跳过检查时可继续，仍需人工验证。"),
  }[mode];
}

export function deliveryState(record:CoordinationRecord) {
  if (record.progress?.state!=='review') return;
  switch (record.tasks.at(-1)?.round?.phase) {
    case 'published': return tr("已采纳");
    case 'reverted': return tr("已撤销");
    case 'discarded': return tr("已丢弃");
  }
}

// A decision alone does not transfer a session. Preserve the original grant.
export function workingMember(record:CoordinationRecord, item:TaskGrant) {
  const task=record.tasks.find(t=>t.taskId===item.taskId);
  const handoff=record.progress?.events.slice().reverse().find(e=>
    e.kind==='handoff' && e.taskId===item.taskId && e.member && e.sessionId);
  if (!handoff?.member || !handoff.sessionId || (task?.sessionId && task.sessionId!==handoff.sessionId))
    return {member:item.member,label:item.label,sessionId:task?.sessionId};
  const worker=record.grant.backupMembers?.find(m=>m.id===handoff.member);
  return {member:handoff.member,label:worker?.label || handoff.member,sessionId:handoff.sessionId};
}

export function controls(p: GoalProgress): GoalAction['action'][] {
  const result: GoalAction['action'][]=[];
  if (p.state==='interrupted') return p.canRecover ? ['recover'] : [];
  if (!['running','pausing','paused','waiting'].includes(p.state)) return result;
  if (p.state==='running') result.push('pause');
  if (p.canResume && (p.state==='paused'||p.state==='waiting')) result.push('resume');
  result.push('takeover','stop');
  return result;
}
