import type { BrowserCheck, BrowserStep, CheckPhase, Device, Scheme, StepState } from '../../shared/checks';
import type { DeliverablesProps } from '../../shared/artifacts';

export type Feedback = DeliverablesProps['onFeedback'];

export const devices: Record<Device, string> = { desktop: '桌面', tablet: '平板', phone: '手机' };
export const schemes: Record<Scheme, string> = { light: '浅色', dark: '深色' };
export const phases: Record<CheckPhase, string> = {
  confirming: '等待确认', running: '验收中', paused: '已暂停', manual: '手动接管',
  passed: '验收通过', failed: '验收失败', stopped: '已停止', incomplete: '未完整验证',
};
export const labels: Record<StepState, string> = {
  pending: '待检查', running: '进行中', passed: '通过', failed: '失败', skipped: '未验证', attention: '需核对',
};
export const kinds: Record<BrowserStep['kind'], string> = {
  page: '页面', function: '功能', visual: '界面', model: '模型分析',
  network: '网络', console: '控制台', repair: '修复',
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
    repair ? '请核对并修复以下网页验收问题，完成后复测。' : '请帮我分析这次网页验收的结果。',
    [check.title, phases[check.phase], check.runId && '运行 ' + check.runId].filter(Boolean).join(' · '),
    check.message,
    ...steps.map(step => [stepLabel(step), labels[stepStatus(step, active(check))], step.title, step.detail?.slice(0, 500)].filter(Boolean).join(' · ')),
    !item && issues.length > steps.length && '另有 ' + (issues.length - steps.length) + ' 项，请查看验收报告。',
  ].filter(Boolean).join('\n').slice(0, 5000);
}
