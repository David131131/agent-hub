import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/core/index.js';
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

export async function listModelCatalogs(projectDir?: string): Promise<AgentModelCatalog[]> {
  const cfg = loadConfig(projectDir);
  const codexDefault = readCodexDefaultModel();
  const geminiModels = await fetchGeminiModels(cfg.agents.gemini.bin);

  return [
    {
      id: 'claude',
      models: [
        { id: 'opus', label: 'Opus（最强推理）' },
        { id: 'sonnet', label: 'Sonnet（均衡主力）' },
        { id: 'haiku', label: 'Haiku（快速轻量）' },
        { id: 'fable', label: 'Fable' },
      ],
      efforts: [
        { id: 'low', label: '低' },
        { id: 'medium', label: '中' },
        { id: 'high', label: '高' },
        { id: 'xhigh', label: '超高' },
        { id: 'max', label: '最大' },
      ],
      allowCustomModel: true,
    },
    {
      id: 'codex',
      models: codexDefault ? [{ id: codexDefault, label: `${codexDefault}（当前默认）` }] : [],
      efforts: [
        { id: 'low', label: '低' },
        { id: 'medium', label: '中' },
        { id: 'high', label: '高' },
        { id: 'xhigh', label: '超高' },
      ],
      allowCustomModel: true,
    },
    {
      id: 'gemini',
      models: geminiModels,
      efforts: [
        { id: 'none', label: '关' },
        { id: 'low', label: '低' },
        { id: 'medium', label: '中' },
        { id: 'high', label: '高' },
        { id: 'xhigh', label: '超高' },
        { id: 'max', label: '最大' },
      ],
      allowCustomModel: true,
    },
  ];
}
