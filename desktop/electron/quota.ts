import { AGENT_IDS, type ProviderId, loadConfig, providerId, saveQuotaSnapshot } from '../../src/core/index.js';
import { runCommand } from '../../src/core/exec.js';
import { providerPaused } from '../../src/core/providerAccess.js';
import { extractJson } from '../../src/core/json.js';
import type { AgentQuota, QuotaBucket } from '../src/shared/types.js';
import { fetchCodexQuota, stopQuotaServers } from './codexUsage.js';
import { claudeQuotaGrant, disabledClaudeQuota, fetchClaudeQuota, setClaudeQuotaConsent } from './claudeUsage.js';

interface AgyUsageBucket {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

interface AgyUsageResponse {
  status?: string;
  error?: unknown;
  command?: {
    name?: string;
    data?: {
      groups?: {
        name?: string;
        buckets?: AgyUsageBucket[];
      }[];
    };
  };
}

function normalizeWindow(w?: string, id?: string): QuotaBucket['window'] {
  if (w === '5h' || (id && id.includes('5h'))) return '5h';
  if (w === 'weekly' || (id && id.includes('weekly'))) return 'weekly';
  return 'other';
}

const GEMINI_CACHE_MS = 45_000;
let geminiCache: { key: string; at: number; value: AgentQuota } | undefined;

const pendingGemini = new Map<string, Promise<AgentQuota>>();
let geminiGrant = new AbortController();
const generation = new Map<ProviderId, number>();
export function resetProviderQuota(id: ProviderId) {
  generation.set(id, (generation.get(id) ?? 0) + 1);
  if (id === 'codex') stopQuotaServers();
  if (id === 'gemini') {
    geminiGrant.abort();
    geminiGrant = new AbortController();
    pendingGemini.clear();
    geminiCache = undefined;
  }
  // Invalidate in-flight reads without granting consent or changing saved preferences.
  if (id === 'claude' && claudeQuotaGrant()) {
    setClaudeQuotaConsent(false);
    setClaudeQuotaConsent(true);
  }
}
export function fetchGeminiQuota(bin: string, force = false): Promise<AgentQuota> {
  const existing = pendingGemini.get(bin);
  if (existing) return existing;
  const query = readGemini(bin, force).finally(() => { if (pendingGemini.get(bin) === query) pendingGemini.delete(bin); });
  pendingGemini.set(bin, query);
  return query;
}
async function readGemini(bin: string, force = false): Promise<AgentQuota> {
  if (!force && geminiCache && geminiCache.key === bin && Date.now() - geminiCache.at < GEMINI_CACHE_MS) {
    return geminiCache.value;
  }
  const signal = geminiGrant.signal;
  const r = await runCommand(bin, ['usage', '--json'], { timeoutMs: 20_000, signal });
  signal.throwIfAborted();
  if (r.spawnError || r.exitCode !== 0) {
    return {
      id: 'gemini',
      supported: true,
      available: false,
      buckets: [],
      note: r.spawnError ? '未安装' : '无法读取额度',
    };
  }
  const parsed = extractJson(r.stdout) as AgyUsageResponse | undefined;
  const groups = parsed?.command?.data?.groups;
  if (!parsed || parsed.status !== 'SUCCESS' || !Array.isArray(groups)) {
    return {
      id: 'gemini',
      supported: true,
      available: false,
      buckets: [],
      note: '暂未登录或版本不支持',
    };
  }

  const buckets: QuotaBucket[] = [];
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue;
    for (const b of group.buckets) {
      if (typeof b?.remaining_fraction !== 'number' || !Number.isFinite(b.remaining_fraction)) continue;
      const win = normalizeWindow(b.window, b.id);
      buckets.push({
        id: b.id ?? `${group.name ?? 'gemini'}-${win}`,
        label: win === '5h' ? '5h' : win === 'weekly' ? '周' : (b.name ?? '额度'),
        window: win,
        remainingFraction: Math.max(0, Math.min(1, b.remaining_fraction)),
        resetTime: b.reset_time,
      });
    }
  }

  // Sort 5h before weekly so the short-term window appears first.
  const order: Record<QuotaBucket['window'], number> = { '5h': 0, weekly: 1, other: 2 };
  buckets.sort((a, b) => order[a.window] - order[b.window]);

  const value: AgentQuota = {
    id: 'gemini',
    supported: true,
    available: buckets.length > 0,
    buckets,
    note: buckets.length ? undefined : '暂无额度数据',
  };
  geminiCache = { key: bin, at: Date.now(), value };
  return value;
}

export async function fetchAllQuotas(projectDir?: string, force = false, providers?: readonly ProviderId[]): Promise<AgentQuota[]> {
  const cfg = loadConfig(projectDir);
  const revisions = new Map(generation);
  // The renderer can narrow the request. The saved team remains authoritative.
  const team = projectDir ? new Set(cfg.enabledAgents.map(providerId)) : undefined;
  const selected = AGENT_IDS.filter(id => !providerPaused(id) && (!team || team.has(id)) && (!providers || providers.includes(id)));
  const consent = selected.includes('claude') ? claudeQuotaGrant() : undefined;
  const at = Date.now();
  const readers: Partial<Record<ProviderId, () => Promise<AgentQuota>>> = {
    claude: () => consent ? fetchClaudeQuota(force) : Promise.resolve(disabledClaudeQuota()),
    codex: () => fetchCodexQuota(cfg.agents.codex.bin, force),
    gemini: () => fetchGeminiQuota(cfg.agents.gemini.bin, force),
  };
  const quotas = await Promise.all(
    selected.map(async (id): Promise<AgentQuota> => {
      const read = readers[id];
      if (!read) return { id, supported: false, available: false, buckets: [], note: '未提供额度接口' };
      try {
        return await read();
      } catch {
        return { id, supported: true, available: false, buckets: [], note: '暂时无法读取额度' };
      }
    }),
  );
  // Another provider can be slow enough for permission to change mid-refresh.
  if (consent?.aborted) {
    const index = quotas.findIndex((q) => q.id === 'claude');
    if (index >= 0) quotas[index] = disabledClaudeQuota();
  }
  const current = quotas.filter(q => !providerPaused(q.id) &&
    revisions.get(providerId(q.id)) === generation.get(providerId(q.id)));
  if (current.some(q => q.supported)) saveQuotaSnapshot(cfg, current, at);
  return current;
}
