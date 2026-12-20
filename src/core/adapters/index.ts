import { LocalAdapter } from './local.js';
import { CompatibleAdapter } from './compatible.js';
import { KimiAdapter } from './kimi.js';
import type { HubConfig } from '../config.js';
import {
  agentMeta,
  isLocalAgent,
  isProvider,
  modelSettings,
  providerId,
  roster,
  type ProviderId,
  type AgentId,
} from '../registry.js';
import type { AgentAdapter } from './base.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { DshAdapter } from './dsh.js';
import { GeminiAdapter } from './gemini.js';

// Injected adapter sets (including offline clients) may only implement part of the directory.
export type AdapterMap = Partial<Record<AgentId, AgentAdapter>>;
export function requireAdapter(adapters: AdapterMap, id: AgentId): AgentAdapter {
  const adapter = adapters[id];
  if (!adapter) throw new Error('当前运行环境未接入 ' + agentMeta(id).name);
  return adapter;
}

// Node-only implementations are separate from the renderer-safe directory.
const factories = {
  kimi: (config, choice) => new KimiAdapter({ ...config.agents.kimi, ...choice }),
  ollama: (_config, choice) => new LocalAdapter('ollama', choice.model),
  lmstudio: (_config, choice) => new LocalAdapter('lmstudio', choice.model),
  qwen: (_config, choice) => new CompatibleAdapter(choice.model, 'qwen'),
  minimax: (_config, choice) => new CompatibleAdapter(choice.model, 'minimax'),
  glm: (_config, choice) => new CompatibleAdapter(choice.model, 'glm'),
  grok: (_config, choice) => new CompatibleAdapter(choice.model, 'grok'),
  doubao: (_config, choice) => new CompatibleAdapter(choice.model, 'doubao'),
  compatible: (_config, choice) => new CompatibleAdapter(choice.model),
  claude: (config, choice) => new ClaudeAdapter({ ...config.agents.claude, ...choice }),
  codex: (config, choice) => new CodexAdapter({ ...config.agents.codex, ...choice }),
  dsh: (config, choice) => new DshAdapter({ ...config.agents.dsh, ...choice }),
  gemini: (config, choice) => new GeminiAdapter({ ...config.agents.gemini, ...choice }),
} satisfies Record<ProviderId, (config: HubConfig, choice: { model?: string; effort?: string }) => AgentAdapter>;

function createAdapter(config: HubConfig, id: AgentId): AgentAdapter {
  const provider = providerId(id);
  // A model override in a cloned project must not initiate local discovery before opt-in.
  const selected = !isLocalAgent(id) || config.enabledAgents.includes(id);
  const adapter = factories[provider](config, selected ? modelSettings(config.agents, id) : {});
  if (isProvider(id)) return adapter;
  const { name } = agentMeta(id);
  return {
    id,
    name,
    strengths: adapter.strengths,
    installCommand: adapter.installCommand,
    loginCommand: () => adapter.loginCommand(),
    detect: async (opts) => ({ ...(await adapter.detect(opts)), id, name }),
    run: (prompt, opts) => adapter.run(prompt, opts),
  };
}

export function createAdapters(config: HubConfig): Record<AgentId, AgentAdapter> {
  return Object.fromEntries(roster(config.enabledAgents).map((id) => [id, createAdapter(config, id)])) as Record<
    AgentId,
    AgentAdapter
  >;
}

export type { AgentAdapter } from './base.js';
export { KimiAdapter, CompatibleAdapter, LocalAdapter, ClaudeAdapter, CodexAdapter, GeminiAdapter, DshAdapter };
