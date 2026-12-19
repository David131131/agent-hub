import type { HubConfig } from '../config.js';
import type { AgentId } from '../types.js';
import type { AgentAdapter } from './base.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { GeminiAdapter } from './gemini.js';

export type AdapterMap = Record<AgentId, AgentAdapter>;

export function createAdapters(config: HubConfig): AdapterMap {
  return {
    claude: new ClaudeAdapter(config.agents.claude),
    codex: new CodexAdapter(config.agents.codex),
    gemini: new GeminiAdapter(config.agents.gemini),
  };
}

export type { AgentAdapter } from './base.js';
export { ClaudeAdapter, CodexAdapter, GeminiAdapter };
