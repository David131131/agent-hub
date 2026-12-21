import type { RepairPhase, RepairRecord } from '../../shared/repairs.js';

export const labels: Record<RepairPhase, string> = {
  confirming: '等待确认', repairing: '正在修复', ready: '待复验', launching: '正在启动',
  checking: '正在复验', passed: '复验通过', failed: '未通过', stopped: '已停止', incomplete: '待人工确认',
};
export function inProgress(r: RepairRecord) {
  return ['confirming', 'repairing', 'launching', 'checking'].includes(r.phase);
}
export const repairFilters = { ...labels, manual: '等待你操作', paused: '已暂停', partial: '所测步骤通过' };

export function statusFilter(r: RepairRecord): keyof typeof repairFilters {
  if (r.phase === 'checking') {
    if (r.after?.phase === 'manual' || r.after?.phase === 'paused') return r.after.phase;
  }
  if (r.phase === 'passed') {
    if (r.after?.phase !== 'passed' || !r.after.steps.length ||
        r.after.steps.some((s, i) => s.state !== 'passed' || !resultAt(r, i)) ||
        r.after.steps.length < prefixLength(r)) return 'incomplete';
    if (r.partial || r.after.steps.length !== r.before.steps.length) return 'partial';
  }
  return r.phase;
}

export function repairState(r: RepairRecord) {
  if (r.phase === 'checking' && r.after?.phase === 'confirming') return '等待验收授权';
  return repairFilters[statusFilter(r)];
}

export function prefixLength(r: RepairRecord) {
  return Math.max(...r.selected) + 1;
}

// Retests keep the original order, possibly ending at the last selected failure.
export function resultAt(row: RepairRecord, index: number) {
  const old = row.before.steps[index];
  const step = row.after?.steps[index];
  return step && old && step.action === old.action && step.expected === old.expected && step.target === old.target
    ? step : undefined;
}
