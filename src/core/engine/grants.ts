import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { HubConfig } from '../config.js';
import { apiCredentials, localChoice } from '../connections.js';
import { projectKey } from '../projectIdentity.js';
import {
  CLOUD_ENDPOINTS,
  canHostHub,
  modelSettings,
  providerId,
  supportsRole,
  type AgentId,
  type EngineView,
} from '../registry.js';

export interface EngineTarget {
  agent: AgentId;
  provider: 'ollama' | 'lmstudio' | 'compatible';
  model: string;
  port?: number;
  endpoint?: string;
  identity: string;
}

// A connector can also serve models with their own agent. Neither switching to
// an API alias nor losing a vendor binary should enable the Hub tool loop.
const reservedFamily =
  /claude|anthropic|codex|openai|chatgpt|gpt\d?|gemini|antigravity|google|deepseek|dsh|moonshot|kimi|qwen|qianwen|copilot|tongyi|bailian|alibaba|minimax|zhipu|chatglm|glm\d?|zcode|bigmodel|grok|xai|doubao|seedcode|bytedance|volcengine|mistral|devstral|codestral|千问|通义|豆包|智谱|月之暗面|深度求索/i;
function compact(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}
export function reservedModel(model: string, endpoint?: string) {
  if (reservedFamily.test(compact(model))) return true;
  if (!endpoint) return false;
  const url = new URL(endpoint);
  return (
    Object.values(CLOUD_ENDPOINTS).some((list) => list.some((item) => new URL(item.url).hostname === url.hostname)) ||
    reservedFamily.test(compact(url.hostname)) ||
    /(^|\.)(?:z\.ai|api\.x\.ai|googleapis\.com|volces\.com|azure\.com)$/i.test(url.hostname)
  );
}

export function engineTarget(config: HubConfig, agent: AgentId): EngineTarget {
  const provider = providerId(agent);
  if (
    !config.enabledAgents.includes(agent) ||
    !canHostHub(agent) ||
    (provider !== 'ollama' && provider !== 'lmstudio' && provider !== 'compatible')
  )
    throw Error('该成员保留原有 Agent，不允许改用 Hub 工具。');
  const api = provider === 'compatible' ? apiCredentials(provider) : undefined;
  const local = provider === 'compatible' ? undefined : localChoice(provider);
  const model = modelSettings(config.agents, agent).model || api?.model || local?.model;
  if (
    !model ||
    model.length > 200 ||
    /[\x00-\x1F\x7F]/.test(model) ||
    !compact(model) ||
    /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(model) ||
    /^(?:auto|default|latest|unknown|model|router|automatic)$/i.test(model.trim()) ||
    (!local && !api)
  )
    throw Error('请先选择可确认来源的具体模型并配置连接。');
  if (reservedModel(model, api?.url)) throw Error('该模型或服务有厂商 Agent，保留原有接入，不可启用 Hub 工具。');
  // Includes account rotation without exposing key material to the renderer.
  const identity = createHash('sha256')
    .update(JSON.stringify([agent, model, local?.port, api?.url, api?.key]))
    .digest('hex');
  return { agent, provider, model, port: local?.port, endpoint: api?.url, identity };
}

// Grants are deliberately process-local. A project file, imported plan or
// serialized renderer snapshot cannot grant filesystem access.
const grants = new Map<string, Map<AgentId, { project: string; identity: string }>>();
export function revokeEngine(dir: string, agent: AgentId) {
  const key = resolve(dir);
  const rows = grants.get(key);
  rows?.delete(agent);
  if (!rows?.size) grants.delete(key);
}
export function recordVerifiedEngine(dir: string, project: string, target: EngineTarget) {
  if (projectKey(dir) !== project) throw Error('项目目录已改变，请重新验证。');
  const key = resolve(dir);
  const rows = grants.get(key) ?? new Map();
  rows.set(target.agent, { project, identity: target.identity });
  grants.set(key, rows);
}
export function grantedWorkers(dir: string, config: HubConfig) {
  const rows = grants.get(resolve(dir));
  if (!rows) return [];
  const result: AgentId[] = [];
  const key = projectKey(dir);
  for (const [agent, grant] of rows) {
    try {
      if (key === grant.project && engineTarget(config, agent).identity === grant.identity) {
        result.push(agent);
        continue;
      }
    } catch {
      /* stale connections lose access */
    }
    revokeEngine(dir, agent);
  }
  return result;
}
export function engineViews(config: HubConfig) {
  const views: Partial<Record<AgentId, EngineView>> = {};
  for (const id of config.enabledAgents) {
    if (supportsRole(id, 'worker')) views[id] = { kind: 'native' };
    else if (!canHostHub(id))
      views[id] = {
        kind: 'reserved',
        reason:
          providerId(id) === 'kimi' ? 'Kimi Code 保留官方只读接入。' : '保留厂商 Agent，当前连接只支持文字对话和评审。',
      };
    else {
      try {
        const target = engineTarget(config, id);
        views[id] = { kind: config.hubWorkers?.includes(id) ? 'hub' : 'candidate', model: target.model };
      } catch (err) {
        views[id] = { kind: 'readonly', reason: (err as Error).message };
      }
    }
  }
  return views;
}
