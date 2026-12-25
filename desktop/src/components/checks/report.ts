import { tr } from '../../i18n/index.js';
import type { BrowserCheck, BrowserStep, CheckPhase, Device, Scheme, StepState } from '../../shared/checks';
import type { DeliverablesProps } from '../../shared/artifacts';

export type Feedback = DeliverablesProps['onFeedback'];

export const devices: Record<Device, string> = { get desktop() { return tr("桌面"); }, get tablet() { return tr("平板"); }, get phone() { return tr("手机"); } };
export const schemes: Record<Scheme, string> = { get light() { return tr("浅色"); }, get dark() { return tr("深色"); } };
export const phases: Record<CheckPhase, string> = {
  get confirming() { return tr("等待确认"); }, get running() { return tr("验收中"); }, get paused() { return tr("已暂停"); }, get manual() { return tr("手动接管"); },
  get passed() { return tr("验收通过"); }, get failed() { return tr("验收失败"); }, get stopped() { return tr("已停止"); }, get incomplete() { return tr("未完整验证"); },
};
export const labels: Record<StepState, string> = {
  get pending() { return tr("待检查"); }, get running() { return tr("进行中"); }, get passed() { return tr("通过"); }, get failed() { return tr("失败"); }, get skipped() { return tr("未验证"); }, get attention() { return tr("需核对"); },
};
export const kinds: Record<BrowserStep['kind'], string> = {
  get page() { return tr("页面"); }, get function() { return tr("功能"); }, get visual() { return tr("界面"); }, get model() { return tr("模型分析"); },
  get network() { return tr("网络"); }, get console() { return tr("控制台"); }, get repair() { return tr("修复"); },
};

export function active(check?: BrowserCheck) {
  return !!check && ['confirming', 'running', 'paused', 'manual'].includes(check.phase);
}

export function problem(step: BrowserStep) {
  return step.state === 'failed' || step.state === 'attention';
}

export function stepStatus(step: BrowserStep, inProgress: boolean): StepState {
  if (!inProgress && (step.state === 'running' || step.state === 'pending')) return 'skipped';
  return step.state;
}

export function stepLabel(step: BrowserStep) {
  return [kinds[step.kind], step.device && devices[step.device], step.scheme && schemes[step.scheme]].filter(Boolean).join(' · ');
}

export function draftText(check: BrowserCheck, item: BrowserStep | undefined, repair: boolean) {
  const issues = check.steps.filter(problem);
  const steps = item ? [item] : issues.slice(0, 8);
  return [
    repair ? tr("请核对并修复以下网页验收问题，完成后复测。") : tr("请帮我分析这次网页验收的结果。"),
    [check.title, phases[check.phase], check.runId && tr("运行 ") + check.runId].filter(Boolean).join(' · '),
    check.message,
    ...steps.map(step => [stepLabel(step), labels[stepStatus(step, active(check))], step.title, step.detail?.slice(0, 500)].filter(Boolean).join(' · ')),
    !item && issues.length > steps.length && tr("另有 ") + (issues.length - steps.length) + tr(" 项，请查看验收报告。"),
  ].filter(Boolean).join('\n').slice(0, 5000);
}
