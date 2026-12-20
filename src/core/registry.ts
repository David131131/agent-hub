/**
 * The only list of built-in providers. Keep this module safe for the isolated
 * renderer: no credentials, process access or executable factories.
 */
export type AgentRole = 'lead' | 'review' | 'worker';
export interface ProviderSpec {
  name: string;
  shortName: string;
  provider: string;
  cli: string;
  connection?: 'local' | 'api';
  initial: string;
  role: string;
  strengths: string;
  roles: readonly AgentRole[];
  session: 'native' | 'transcript';
  color: string;
  terminalColor: 'yellow' | 'green' | 'cyan' | 'magenta';
  supportsImages: boolean;
  efforts: readonly (keyof typeof EFFORT_LABELS)[];
  setting: { label: string; field: string; options?: readonly string[] };
  modelEffortSuffix?: boolean;
  needsNode?: boolean;
  optIn?: boolean;
}

export const EFFORT_LABELS = { off: '关', none: '关', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大' };
function textProvider(name: string, provider: string, color: string, initial: string, connection?: 'local' | 'api'): ProviderSpec {
  return {
    name, provider, color, initial, connection, shortName: name === 'Kimi Code' ? 'Kimi' : name,
    cli: connection ? '' : 'kimi', needsNode: !connection,
    role: '对话 / 规划与评审',
    strengths: '文字对话、制定计划、资料分析、评审和总结，不直接执行命令或修改项目文件',
    roles: ['lead', 'review'], session: 'transcript', supportsImages: false,
    optIn: true, efforts: [], terminalColor: 'cyan', setting: { field: '', label: '' },
  };
}

export const PROVIDERS = {
  claude: {
    name: 'Claude Code',
    shortName: 'Claude',
    provider: 'Anthropic',
    cli: 'claude',
    initial: 'C',
    role: '前端 / 设计与统筹',
    strengths: '前端、UI 与视觉审美、交互设计、复杂推理、代码审查与整合',
    roles: ['lead', 'review', 'worker'],
    session: 'native',
    supportsImages: true,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    setting: {
      field: 'workerPermissionMode',
      label: '权限模式',
      options: ['acceptEdits', 'auto', 'bypassPermissions'],
    },
    color: 'claude',
    terminalColor: 'yellow',
  },
  codex: {
    name: 'Codex',
    shortName: 'Codex',
    provider: 'OpenAI',
    cli: 'codex',
    initial: 'X',
    role: '后端 / 架构与测试',
    strengths: '后端、API、数据库、脚本与自动化、测试、数据处理、部署配置',
    roles: ['lead', 'review', 'worker'],
    session: 'transcript',
    supportsImages: true,
    needsNode: true,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    setting: {
      field: 'workerSandbox',
      label: '执行沙盒',
      options: ['workspace-write', 'read-only', 'danger-full-access'],
    },
    color: 'codex',
    terminalColor: 'green',
  },
  gemini: {
    name: 'Gemini (Antigravity)',
    shortName: 'Gemini',
    provider: 'Google',
    cli: 'agy',
    initial: 'G',
    role: '全栈实现 / 数据调研与总结',
    strengths: '全栈开发、前后端代码与脚本、数据处理、测试、调研文档与执行总结',
    roles: ['lead', 'review', 'worker'],
    session: 'native',
    supportsImages: true,
    modelEffortSuffix: true,
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    setting: { field: 'bin', label: 'CLI 可执行名' },
    color: 'gemini',
    terminalColor: 'cyan',
  },
  dsh: {
    name: 'DeepSeek Harness',
    shortName: 'DSH',
    provider: 'DeepSeek',
    cli: 'dsh',
    initial: 'D',
    role: '开发 / 推理与评审',
    strengths: '代码实现、问题定位、测试设计、方案评审和总结',
    roles: ['lead', 'review', 'worker'],
    session: 'native',
    supportsImages: false,
    needsNode: true,
    optIn: true,
    efforts: ['off', 'low', 'high', 'max'],
    setting: { field: 'workerSandbox', label: '执行沙盒', options: ['workspace-write', 'read-only'] },
    color: 'dsh',
    terminalColor: 'magenta',
  },
  kimi: textProvider('Kimi Code', 'Moonshot AI', 'kimi', 'K'),
  qwen: textProvider('Qwen', '阿里千问', 'qwen', 'Q', 'api'),
  minimax: textProvider('MiniMax', 'MiniMax 开放平台', 'minimax', 'M', 'api'),
  glm: textProvider('GLM', '智谱 Z.AI', 'glm', 'Z', 'api'),
  grok: textProvider('Grok', 'xAI', 'grok', 'G', 'api'),
  doubao: textProvider('豆包', '火山方舟', 'doubao', '豆', 'api'),
  ollama: textProvider('Ollama', '本地模型', 'ollama', 'O', 'local'),
  lmstudio: textProvider('LM Studio', '本地模型', 'lmstudio', 'L', 'local'),
  compatible: textProvider('自定义 API', 'OpenAI 兼容接口', 'compatible', 'A', 'api'),
} as const satisfies Record<string, ProviderSpec>;

// Only standard Chat Completions endpoints. A subscription plan may have a separate endpoint.
export const CLOUD_ENDPOINTS = {
  qwen: [
    { label: '千问 AI 平台 · 国内', url: 'https://maas.qianwenaiapi.com/compatible-mode/v1' },
    { label: 'QwenCloud · 国际', url: 'https://maas.qwencloudapi.com/compatible-mode/v1' },
  ],
  minimax: [
    { label: 'MiniMax · 国内', url: 'https://api.minimax.cn/v1' },
    { label: 'MiniMax · 国际', url: 'https://api.minimax.io/v1' },
  ],
  glm: [
    { label: '智谱开放平台 · 国内', url: 'https://open.bigmodel.cn/api/paas/v4' },
    { label: 'Z.AI · 国际', url: 'https://api.z.ai/api/paas/v4' },
  ],
  grok: [{ label: 'Grok API', url: 'https://api.grok.com/v1' }],
  doubao: [{ label: '火山方舟 · 北京', url: 'https://ark.cn-beijing.volces.com/api/v3' }],
} as const satisfies Partial<Record<keyof typeof PROVIDERS, readonly { label: string; url: string }[]>>;
export type CloudId = keyof typeof CLOUD_ENDPOINTS;
export type ApiProvider = CloudId | 'compatible';
export const CLOUD_IDS = Object.keys(CLOUD_ENDPOINTS) as [CloudId, ...CloudId[]];

export const DSH_MODELS = [
  { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
];
export const KIMI_PACKAGE = '@moonshot-ai/kimi-code@2.10.1';
export const DSH_PACKAGE = '@deepseek-ai/dsh@0.3.0-rc.4';

export type ProviderId = keyof typeof PROVIDERS;
export type MemberId = `${ProviderId}@${string}`;
export type AgentId = ProviderId | MemberId;
export const AGENT_IDS = Object.freeze(Object.keys(PROVIDERS) as ProviderId[]);
// Metered providers must be selected before any project content is sent to them.
export const DEFAULT_AGENT_IDS = Object.freeze(AGENT_IDS.filter((id) => !(PROVIDERS[id] as ProviderSpec).optIn));
export const DEFAULT_LEAD: ProviderId = 'claude';
export const DEFAULT_REVIEWER: ProviderId = 'gemini';

// The self-contained identifier keeps old log entries readable even after removal.
// Names are also used in local log filenames. No path, command or provider overrides.
export function isProvider(id: unknown): id is ProviderId {
  return typeof id === 'string' && Object.hasOwn(PROVIDERS, id);
}
export function isAgentId(id: unknown): id is AgentId {
  if (isProvider(id)) return true;
  if (typeof id !== 'string') return false;
  const i = id.indexOf('@');
  return i > 0 && isProvider(id.slice(0, i)) && /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,19}$/u.test(id.slice(i + 1));
}
export function providerId(id: AgentId): ProviderId {
  return id.split('@', 1)[0] as ProviderId;
}
export function isApiProvider(id: AgentId): id is ApiProvider {
  return id === 'compatible' || Object.hasOwn(CLOUD_ENDPOINTS, id);
}
export function isLocalAgent(id: AgentId) {
  return agentMeta(id).connection === 'local';
}
export function memberId(provider: ProviderId, label: string): MemberId {
  const id: MemberId = `${provider}@${label.trim()}`;
  if (!isAgentId(id)) throw new Error('成员名限 1–20 个字，可用中文、字母、数字、下划线和短横线，以文字或数字开头。');
  return id;
}

export function supportsRole(id: AgentId, role: AgentRole) {
  return isAgentId(id) && (PROVIDERS[providerId(id)] as ProviderSpec).roles.includes(role);
}
export const HUB_TURN_LIMIT = 12;

// A registered vendor agent never becomes a Hub worker, even if its CLI is offline.
// These three connection types are only candidates. Dispatch also requires a live grant.
export function canHostHub(id: AgentId) {
  return isAgentId(id) && ['ollama', 'lmstudio', 'compatible'].includes(providerId(id));
}

export interface EngineView {
  kind: 'native' | 'reserved' | 'candidate' | 'hub' | 'readonly';
  model?: string;
  reason?: string;
}

export function canWork(config: { hubWorkers?: readonly AgentId[] }, id: AgentId) {
  return supportsRole(id, 'worker') || (canHostHub(id) && !!config.hubWorkers?.includes(id));
}

export function agentMeta(id: AgentId): ProviderSpec & { id: AgentId } {
  // History can refer to a provider no longer installed. Never use its label to dispatch.
  if (!isAgentId(id))
    return {
      id,
      name: String(id),
      shortName: String(id),
      initial: '?',
      provider: '',
      cli: '',
      role: '未注册',
      strengths: '',
      efforts: [],
      setting: { field: '', label: '' },
      roles: [],
      color: 'unknown',
      terminalColor: 'cyan',
      session: 'transcript',
      supportsImages: false,
    };
  const spec = PROVIDERS[providerId(id)];
  if (isProvider(id)) return { ...spec, id };
  const label = id.slice(id.indexOf('@') + 1);
  return { ...spec, id, shortName: label, name: label + ' · ' + spec.shortName };
}

export function roster(enabled: readonly AgentId[], custom?: object): AgentId[] {
  return [...new Set<AgentId>([...AGENT_IDS, ...enabled, ...Object.keys(custom ?? {}).filter(isAgentId)])];
}

// Connection state belongs to a provider. Execution identity belongs to a member.
export function memberStatuses<T extends {
  id: AgentId;
  name: string;
  auth?: string;
  installed?: boolean;
  pingTarget?: AgentId;
  pingPassed?: boolean;
}>(
  statuses: readonly T[],
  enabled: readonly AgentId[],
): T[] {
  const base = statuses.filter((s) => isProvider(s.id));
  const extra: T[] = [];
  for (const id of enabled) {
    if (isProvider(id)) continue;
    // Local members may use distinct model files. An online service alone is insufficient.
    const own = isLocalAgent(id) ? statuses.find(s => s.id === id) : undefined;
    const source = own ?? base.find((s) => s.id === providerId(id));
    if (!source) continue;
    const member = { ...source, id, name: agentMeta(id).name };
    if (!own && (source.pingTarget || source.pingPassed) && source.installed && source.auth === 'ok') {
      const tested = source.pingTarget === id;
      extra.push({
        ...member,
        pingPassed: tested,
        detail: tested ? '测试调用成功' : '账号已连通，此成员的模型尚未测试。',
      });
    } else extra.push(own ? member : { ...member, pingPassed: false });
  }
  return [...base, ...extra];
}

type Choice = { model?: string; effort?: string };
export function modelSettings(agents: Record<ProviderId, Choice> & Partial<Record<MemberId, Choice>>, id: AgentId) {
  const base = agents[providerId(id)];
  return { model: agents[id]?.model ?? base.model, effort: agents[id]?.effort ?? base.effort };
}

export function effortOptions(id: ProviderId) {
  return PROVIDERS[id].efforts.map((effort) => ({ id: effort, label: EFFORT_LABELS[effort] }));
}

/** A provider slot in a user's fallback order also covers its named members. */
export function memberOrder(order: readonly AgentId[], enabled: readonly AgentId[]): AgentId[] {
  const members = enabled.filter((id) => !isProvider(id));
  return [
    ...new Set(
      order.flatMap((id) => (isProvider(id) ? [id, ...members.filter((member) => providerId(member) === id)] : [id])),
    ),
  ];
}

export function memberForProvider(enabled: readonly AgentId[], provider: ProviderId) {
  return enabled.includes(provider) ? provider : enabled.find((id) => providerId(id) === provider);
}
