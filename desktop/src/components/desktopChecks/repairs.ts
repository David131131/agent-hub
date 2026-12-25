import { tr } from '../../i18n/index.js';
import type { RepairOffer, RepairPhase, RepairPreflight, RepairRecord, ReplayAttempt } from '../../shared/repairs.js';

export const labels: Record<RepairPhase, string> = {
  get confirming() { return tr("等待确认"); }, get repairing() { return tr("正在修复"); }, get ready() { return tr("待复验"); }, get launching() { return tr("正在启动"); },
  get checking() { return tr("正在复验"); }, get passed() { return tr("复验通过"); }, get failed() { return tr("未通过"); }, get stopped() { return tr("已停止"); }, get incomplete() { return tr("待人工确认"); },
};
export function inProgress(r: RepairRecord) {
  return ['confirming', 'repairing', 'launching', 'checking'].includes(r.phase);
}
export const repairFilters = { ...labels, get needsManual() { return tr("待手动验证"); }, get stale() { return tr("来源已变化"); }, get manual() { return tr("等待你操作"); }, get paused() { return tr("已暂停"); }, get partial() { return tr("所测步骤通过"); } };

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
  if (r.phase === 'checking' && r.after?.phase === 'confirming') return tr("等待验收授权");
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

export const readiness = { get automatic() { return tr("可自动复验"); }, get manual() { return tr("需手动复验"); }, get stale() { return tr("来源已变化"); } };

export function preflightInfo(p: RepairPreflight, includeEntry = true) {
  return [includeEntry && p.entry, p.electronVersion && 'Electron ' + p.electronVersion,
    p.dependencyCount != null && p.dependencyCount + tr(" 项依赖")].filter(Boolean).join(' · ');
}

export function budgetText(offer: RepairOffer) {
  if (offer.remaining != null) return Number.isSafeInteger(offer.remaining) && offer.remaining >= 0 ? offer.remaining + tr(" 次") : tr("未能确认");
  return offer.reason || offer.preflight?.mode === 'stale' ? tr("未能确认") : tr("未设上限");
}

export function repairBlock(offer: RepairOffer) {
  if (offer.reason) return offer.reason;
  if (offer.preflight?.mode === 'stale') return tr("来源无法核实，本次修复已阻止。");
  if (!offer.preflight || !offer.token || !offer.sourceHead) return tr("预检信息不完整，请重新预检。");
  if (offer.remaining != null && (!Number.isSafeInteger(offer.remaining) || offer.remaining < 0)) return tr("项目预算读取失败，请重新预检。");
  if (offer.remaining === 0) return tr("今日调用次数已用完，请查看项目预算。");
  if (!offer.agents.length) return tr("没有可用成员，请检查项目团队和成员授权。");
  return '';
}

export const stages: Record<ReplayAttempt['stage'], string> = {
  get preflight() { return tr("环境预检"); }, get launch() { return tr("启动应用"); }, get window() { return tr("窗口就绪检查"); }, get check() { return tr("检查步骤"); }, get cancelled() { return tr("用户取消"); },
};

export function attemptResult(a: ReplayAttempt) {
  if (a.stage === 'cancelled' || a.phase === 'stopped') return tr("已取消");
  if (a.stage !== 'check') return tr("未执行检查");
  if (a.phase === 'failed') return tr("检查未通过");
  if (a.phase !== 'passed' || a.total <= 0 || a.passed !== a.total) return tr("未完整验证");
  return a.partial ? tr("所测步骤通过") : tr("复验通过");
}

export function attemptSummary(a: ReplayAttempt) {
  return a.stage === 'cancelled' ? stages.cancelled : stages[a.stage] + ' · ' + attemptResult(a);
}

export function advice(a: ReplayAttempt) {
  if (a.phase === 'passed') return a.partial ? tr("未覆盖的步骤仍需完整复验。") : '';
  switch (a.stage) {
    case 'preflight': return tr("核对入口、锁文件和本机依赖，处理缺项后重新检查。");
    case 'launch': return tr("检查应用入口、构建产物和启动权限，再重试复验。");
    case 'window': return tr("让试运行窗口保持可见，确认应用没有退出或卡在启动页。");
    case 'check': return a.phase === 'failed' ? tr("对照失败步骤的预期和实际结果，确认是否需要调整候选。")
      : tr("核对未完成的步骤，必要时手动接管。");
    case 'cancelled': return tr("需要时可重新授权，继续验证已有候选。");
  }
}
