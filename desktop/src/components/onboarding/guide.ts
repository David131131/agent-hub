import { tr } from '../../i18n/index.js';
import { setupAgent } from '../../shared/setup.js';
import { providerId, type AgentId, type AgentSnapshot, type HubConfig } from '../../shared/types.js';
import { connectionState, paused } from '../accountControls/model.js';

export function initialSelection(enabled: AgentId[], statuses: AgentSnapshot[], preferred: AgentId) {
  const active = enabled.filter(id => !paused(providerId(id), statuses));
  return setupAgent(active.length ? active : enabled, statuses, preferred);
}

// In Accounts the user can test a sibling alias. Here the selected tile must
// also be the only target in the confirmation dialog, including named agents.
export function guideConfig(config: HubConfig | undefined, selected: AgentId | undefined): HubConfig | undefined {
  if (!config || !selected) return config;
  const [first, ...others] = config.enabledAgents.filter(id =>
    id === selected || providerId(id) !== providerId(selected));
  return first ? { ...config, enabledAgents: [first, ...others] } : undefined;
}

export type GuideStep = 'tool' | 'account' | 'test' | 'ready';

export function guideStep(id: AgentId, statuses: AgentSnapshot[], verified: boolean): GuideStep {
  const { active, state } = connectionState(id, statuses);
  if (!state?.installed) return 'tool';
  if (!active) return 'account';
  if (verified) return 'ready';
  return state.auth === 'ok' ? 'test' : 'account';
}

export function guideHint(id: AgentId, statuses: AgentSnapshot[], localOnly: boolean) {
  const { state, disabled, label } = connectionState(id, statuses);
  if (localOnly) return tr("仅本地模式下，官方 Agent 暂停调用。");
  if (disabled) return tr("启用后会恢复所有项目的连接，不会发送测试消息。");
  if (!state) return tr("请先检测本机的安装与登录状态。检测不会发送消息。");
  if (!state.installed) {
    if (providerId(id) === 'gemini') return tr("按 Google 官方指南安装 Antigravity，完成后回到这里重新检测。");
    if (label === '需升级') return tr("请先升级官方工具，再检查登录状态。");
    return tr("确认安装后会下载官方工具。已有账号可继续使用。");
  }
  if (state.auth === 'missing') {
    return providerId(id) === 'dsh' ? tr("请配置 DeepSeek 密钥。它将以明文保存在本机。")
      : tr("请使用官方账号授权，完成后回到这里测试连接。");
  }
  if (state.auth === 'unknown') return tr("登录状态待确认。单独测试会发送一条短消息，可能消耗额度。");
  return tr("仅向所选成员发送一条测试消息，可能消耗额度。");
}
