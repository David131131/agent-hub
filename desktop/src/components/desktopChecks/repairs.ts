import type { RepairOffer, RepairPhase, RepairPreflight, RepairRecord, ReplayAttempt } from '../../shared/repairs.js';

export const labels: Record<RepairPhase, string> = {
  confirming: '等待确认', repairing: '正在修复', ready: '待复验', launching: '正在启动',
  checking: '正在复验', passed: '复验通过', failed: '未通过', stopped: '已停止', incomplete: '待人工确认',
};
export function inProgress(r: RepairRecord) {
  return ['confirming', 'repairing', 'launching', 'checking'].includes(r.phase);
}
export const repairFilters = { ...labels, needsManual: '待手动验证', stale: '来源已变化', manual: '等待你操作', paused: '已暂停', partial: '所测步骤通过' };

export function statusFilter(r: RepairRecord): keyof typeof repairFilters {
  if (!inProgress(r) && r.preflight?.mode === 'stale') return 'stale';
  if (r.phase === 'ready' && (r.preflight?.mode === 'manual' || r.manualOnly)) return 'needsManual';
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

export const readiness = { automatic: '可自动复验', manual: '需手动复验', stale: '来源已变化' };

export function preflightInfo(p: RepairPreflight, includeEntry = true) {
  return [includeEntry && p.entry, p.electronVersion && 'Electron ' + p.electronVersion,
    p.dependencyCount != null && p.dependencyCount + ' 项依赖'].filter(Boolean).join(' · ');
}

export function budgetText(offer: RepairOffer) {
  if (offer.remaining != null) return Number.isSafeInteger(offer.remaining) && offer.remaining >= 0 ? offer.remaining + ' 次' : '未能确认';
  return offer.reason || offer.preflight?.mode === 'stale' ? '未能确认' : '未设上限';
}

export function repairBlock(offer: RepairOffer) {
  if (offer.reason) return offer.reason;
  if (offer.preflight?.mode === 'stale') return '来源无法核实，本次修复已阻止。';
  if (!offer.preflight || !offer.token || !offer.sourceHead) return '预检信息不完整，请重新预检。';
  if (offer.remaining != null && (!Number.isSafeInteger(offer.remaining) || offer.remaining < 0)) return '项目预算读取失败，请重新预检。';
  if (offer.remaining === 0) return '今日调用次数已用完，请查看项目预算。';
  if (!offer.agents.length) return '没有可用成员，请检查项目团队和成员授权。';
  return '';
}

export const stages: Record<ReplayAttempt['stage'], string> = {
  preflight: '环境预检', launch: '启动应用', window: '窗口就绪检查', check: '检查步骤', cancelled: '用户取消',
};

export function attemptResult(a: ReplayAttempt) {
  if (a.stage === 'cancelled' || a.phase === 'stopped') return '已取消';
  if (a.stage !== 'check') return '未执行检查';
  if (a.phase === 'failed') return '检查未通过';
  if (a.phase !== 'passed' || a.total <= 0 || a.passed !== a.total) return '未完整验证';
  return a.partial ? '所测步骤通过' : '复验通过';
}

export function attemptSummary(a: ReplayAttempt) {
  return a.stage === 'cancelled' ? stages.cancelled : stages[a.stage] + ' · ' + attemptResult(a);
}

export function advice(a: ReplayAttempt) {
  if (a.phase === 'passed') return a.partial ? '未覆盖的步骤仍需完整复验。' : '';
  switch (a.stage) {
    case 'preflight': return '核对入口、锁文件和本机依赖，处理缺项后重新检查。';
    case 'launch': return '检查应用入口、构建产物和启动权限，再重试复验。';
    case 'window': return '让试运行窗口保持可见，确认应用没有退出或卡在启动页。';
    case 'check': return a.phase === 'failed' ? '对照失败步骤的预期和实际结果，确认是否需要调整候选。'
      : '核对未完成的步骤，必要时手动接管。';
    case 'cancelled': return '需要时可重新授权，继续验证已有候选。';
  }
}
