import { tr } from '../i18n/index.js';
import { paused as globallyPaused } from './accountControls/model.js';
import { verifiedTarget } from '../shared/setup.js';
import {
  agentMeta, modelSettings, providerId, type AgentId, type AgentSnapshot, type HubConfig, type ProviderId,
} from '../shared/types.js';

export type ConnectionTab = 'cli' | 'cloud' | 'local' | 'api';
export type AccountChecks = Partial<Record<ProviderId, 'passed' | 'changed'>>;
type HealthState = 'passed' | 'unchecked' | 'issue' | 'paused';

export function teamHealth(
  config: HubConfig, statuses: readonly AgentSnapshot[], localOnly = false, checks: AccountChecks = {},
) {
  const members = config.enabledAgents.map((id: AgentId) => {
    const account = providerId(id);
    const connection = agentMeta(id).connection;
    const tab: ConnectionTab = connection === 'local' ? 'local'
      : account === 'compatible' ? 'api' : connection === 'api' ? 'cloud' : 'cli';
    const result = (label: string, state: HealthState = 'unchecked') => ({ id, label, state, tab });
    if (globallyPaused(account, statuses)) return result(tr("全局已关闭"), 'paused');
    if (localOnly && tab !== 'local') return result(tr("仅本地模式暂停"), 'paused');

    // The account form tests the saved default. It cannot attest to a
    // project-specific model or a named member, even on the same account.
    const model = modelSettings(config.agents, id).model || undefined;
    const check = checks[account];
    if (check === 'changed') return result(tr("待检测"));
    if (check === 'passed' && id === account && !model) return result(tr("测试通过"), 'passed');

    const status = statuses.find((s) => s.id === id);
    if (!status) return result(tr("待检测"));
    if (!status.installed || status.auth === 'missing') {
      if (tab === 'local') return result(tr("检查本地服务"), 'issue');
      if (tab !== 'cli' || (status.installed && account === 'dsh')) return result(tr("检查配置"), 'issue');
      return result(status.installed ? tr("检查登录") : tr("检查安装"), 'issue');
    }
    if (check === 'passed') return result(id === account ? tr("模型待测") : tr("成员待测"));
    // API probes report a model id. CLI and local probes attest to a
    // specific member and may omit the model id entirely.
    if (verifiedTarget(status, id, connection === 'api' || status.pingModel ? model : undefined))
      return result(tr("测试通过"), 'passed');
    if (status.pingTarget && status.pingTarget !== id) return result(tr("成员待测"));
    if (status.pingTarget === id && status.pingPassed === false) return result(tr("测试失败"), 'issue');
    if (status.pingTarget === id && status.pingPassed && model && status.pingModel !== model)
      return result(tr("模型待测"));
    if (tab === 'local') return result(status.auth === 'ok' ? tr("本地就绪") : tr("待检测"));
    if (tab !== 'cli' || account === 'dsh' || account === 'kimi') return result(tr("已配置"));
    return result(status.auth === 'ok' ? tr("已登录") : tr("已安装"));
  });
  const count = (state: HealthState) => members.filter((m) => m.state === state).length;
  return { members, passed: count('passed'), issues: count('issue'), paused: count('paused') };
}
