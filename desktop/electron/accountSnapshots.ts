import { agentMeta, createAdapters, loadConfig, providerId, type AgentStatus } from '../../src/core/index.js';
import type { AgentSnapshot } from '../src/shared/types.js';
import { codexInstall, dshInstall, kimiInstall, runtimeCommandPrefix, type runtimeSetup } from './nodeRuntime.js';
import { loginCommandText as formatLogin } from './env.js';
import { pausedStatus, providerPaused } from '../../src/core/providerAccess.js';

export function buildAgentSnapshots(
  runtime: ReturnType<typeof runtimeSetup>,
  statuses: AgentStatus[],
  dir?: string,
  inspectPaused = false,
): AgentSnapshot[] {
  const adapters = createAdapters(loadConfig(dir));
  return statuses.map((s) => {
    const adapter = adapters[s.id] ?? adapters[providerId(s.id)];
    if (!inspectPaused && providerPaused(s.id))
      return { ...pausedStatus(s.id), disabled: true, strengths: adapter.strengths,
        loginHint: '', loginCommandText: '', installCommand: '' };
    const login = adapter.loginCommand();
    const dsh = providerId(s.id) === 'dsh';
    const kimi = providerId(s.id) === 'kimi';
    const current = dsh || kimi ? runtime.dsh : runtime.current;
    const node = agentMeta(s.id).needsNode && current?.info.source !== 'unavailable' ? current : undefined;
    let loginCommandText = '';
    if (!agentMeta(s.id).connection) {
      try {
        loginCommandText = formatLogin(login);
      } catch {
        return {
          ...s,
          auth: 'missing',
          pingPassed: false,
          loginCommandText: '',
          installCommand: '',
          strengths: adapter.strengths,
          loginHint: '请先修正配置中的 CLI 命令。',
          detail: s.name + ' 登录命令无效，请检查命令配置后重新检测。',
        };
      }
    }
    return {
      ...s,
      strengths: adapter.strengths,
      commandPrefix: node && (!dsh || !s.installed) ? runtimeCommandPrefix(node) : undefined,
      installCommand: node
        ? kimi
          ? kimiInstall(node)
          : dsh
            ? dshInstall(node)
            : codexInstall(node)
        : adapter.installCommand,
      loginHint: login.hint,
      loginCommandText,
    };
  });
}
