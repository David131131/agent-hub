import { tr } from '../../i18n/index.js';
import { verifiedTarget } from '../../shared/setup.js';
import {
  AGENT_IDS, agentMeta, modelSettings, providerId,
  type AgentId, type AgentSnapshot, type HubConfig, type ProviderId,
} from '../../shared/types.js';

export const nativeIds = AGENT_IDS.filter(id => !agentMeta(id).connection);
export function paused(id: ProviderId, statuses: readonly AgentSnapshot[]) {
  return statuses.some(s => providerId(s.id) === id && s.disabled === true);
}

export function snapshot(id: AgentId, statuses: readonly AgentSnapshot[]) {
  return statuses.find(s => s.id === id) ?? statuses.find(s => s.id === providerId(id))
    ?? statuses.find(s => providerId(s.id) === providerId(id));
}

export function activation(id: ProviderId, status: AgentSnapshot) {
  if (agentMeta(id).connection) return 'enable';
  if (!status.installed) return 'install';
  // Free detection cannot verify some installed clients without billable inference.
  if (status.auth === 'missing') return id === 'dsh' ? 'dshKey' : 'login';
  return 'enable';
}

export function connectionState(id: AgentId, statuses: readonly AgentSnapshot[], configured?: boolean) {
  const provider = providerId(id);
  const state = snapshot(id, statuses);
  const disabled = paused(provider, statuses);
  const active = !disabled && (configured !== undefined || (!!state?.installed && state.auth !== 'missing'));
  const label = disabled ? '已关闭' : configured !== undefined ? (configured ? '已配置' : '待配置')
    : !state ? '待检测' : !state.installed ? ((provider === 'dsh' || provider === 'kimi') && state.version ? '需升级' : '未安装')
    : state.auth === 'missing' ? (provider === 'dsh' ? '未配置' : '未连接')
    : state.auth === 'unknown' ? (provider === 'dsh' || provider === 'kimi' ? '待测试' : '待确认')
    : verifiedTarget(state, id) ? '测试通过' : '已连接';
  return { state, disabled, active, label };
}

export function roles(id: ProviderId, config?: HubConfig) {
  if (!config) return '';
  const names = [];
  if (providerId(config.lead) === id) names.push(tr("负责人"));
  if (providerId(config.reviewer) === id) names.push(tr("总结人"));
  const members = config.enabledAgents.filter(agent => providerId(agent) === id);
  if (members.length) names.push(...members.map(agent => agentMeta(agent).shortName));
  return names.join('、');
}

export function passed(result: AgentSnapshot, target: AgentId, config?: HubConfig) {
  const model = config && modelSettings(config.agents, target).model;
  return !result.disabled && verifiedTarget(result, target, (result.pingModel && model) || undefined);
}

// Never display raw process output, paths, arguments, secrets or login URLs.
export function safeMessage(value: string | undefined, fallback: string) {
  if (!value || value.length > 150 || !/[\u4e00-\u9fff]/.test(value) ||
    /[\r\n/\\`$=<>~]|终端|命令|路径|PowerShell|\b(?:agy|codex|claude|kimi|dsh)\s+(?:auth|login|--?\w)|\b(?:npm|npx|bash|sudo|cli|token|key|sk-)|[A-Za-z0-9_-]{24,}/i.test(value)) return fallback;
  return value;
}
