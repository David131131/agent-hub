import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENT_IDS, DSH_MODELS, effortOptions, type ProviderId, loadConfig } from '../../src/core/index.js';
import { localChoice, connectionSummary } from '../../src/core/connections.js';
import { listLocalModels } from '../../src/core/localModels/index.js';
import { KimiAdapter } from '../../src/core/adapters/kimi.js';
import { isLocalAgent, type ApiProvider } from '../../src/core/registry.js';
import { runCommand } from '../../src/core/exec.js';
import type { AgentModelCatalog, ModelOption } from '../src/shared/types.js';

const CACHE_MS = 5 * 60_000;
let geminiModelsCache: { bin: string; at: number; models: ModelOption[] } | undefined;

function readCodexDefaultModel(): string | undefined {
  const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
  if (!existsSync(path)) return undefined;
  try {
    const content = readFileSync(path, 'utf8');
    const match = /^model\s*=\s*"([^"]+)"/m.exec(content);
    return match?.[1];
  } catch {
    return undefined;
  }
}

const pendingGemini = new Map<string, Promise<ModelOption[]>>();
export function fetchGeminiModels(bin: string): Promise<ModelOption[]> {
  const existing = pendingGemini.get(bin);
  if (existing) return existing;
  const query = readGemini(bin).finally(() => pendingGemini.delete(bin));
  pendingGemini.set(bin, query);
  return query;
}
async function readGemini(bin: string): Promise<ModelOption[]> {
  if (geminiModelsCache && geminiModelsCache.bin === bin && Date.now() - geminiModelsCache.at < CACHE_MS) {
    return geminiModelsCache.models;
  }
  const r = await runCommand(bin, ['models'], { timeoutMs: 15_000 });
  const models: ModelOption[] = [];
  if (!r.spawnError && r.exitCode === 0) {
    const seen = new Set<string>();
    for (const rawLine of r.stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.toLowerCase().startsWith('fetching')) continue;
      const parts = line.split('\t');
      if (parts.length < 2) continue;
      const id = parts[0]!.trim();
      const label = parts[1]!.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, label });
    }
  }
  if (models.length) {
    geminiModelsCache = { bin, at: Date.now(), models };
  }
  return models;
}

import { providerPaused } from '../../src/core/providerAccess.js';

export async function listModelCatalogs(projectDir?: string): Promise<AgentModelCatalog[]> {
  const cfg = loadConfig(projectDir);
  async function local(provider: 'ollama' | 'lmstudio') {
    const { port, model } = localChoice(provider);
    if (!model) return [];
    const models = await listLocalModels({ provider, port }, { timeoutMs: 4000 });
    return models.filter(m => m.dispatchAllowed && m.source === 'local').map(m => ({ id: m.id, label: m.name || m.id }));
  }
  let settings: ReturnType<typeof connectionSummary> | undefined;
  function api(id: ApiProvider) {
    settings ??= connectionSummary();
    const entry = id === 'compatible' ? settings.api : settings.providers[id];
    return entry ? [{ id: entry.model, label: entry.model }] : [];
  }
  const readers: Record<ProviderId, () => ModelOption[] | Promise<ModelOption[]>> = {
    kimi: async () => (await new KimiAdapter(cfg.agents.kimi).models()).map(id => ({ id, label: id })),
    ollama: () => local('ollama'),
    lmstudio: () => local('lmstudio'),
    qwen: () => api('qwen'),
    minimax: () => api('minimax'),
    glm: () => api('glm'),
    grok: () => api('grok'),
    doubao: () => api('doubao'),
    compatible: () => api('compatible'),
    dsh: () => DSH_MODELS,
    claude: () => [
      { id: 'opus', label: 'Opus（最强推理）' },
      { id: 'sonnet', label: 'Sonnet（均衡主力）' },
      { id: 'haiku', label: 'Haiku（快速轻量）' },
      { id: 'fable', label: 'Fable' },
    ],
    codex: () => {
      const id = readCodexDefaultModel();
      return id ? [{ id, label: id + '（当前默认）' }] : [];
    },
    gemini: () => fetchGeminiModels(cfg.agents.gemini.bin),
  };
  return Promise.all(
    AGENT_IDS.map(async (id) => {
      const models = await Promise.resolve()
        .then(() => providerPaused(id) ? [] : readers[id]())
        .catch(() => []);
      return { id, models: providerPaused(id) ? [] : models, efforts: effortOptions(id), allowCustomModel: !isLocalAgent(id) };
    }),
  );
}
