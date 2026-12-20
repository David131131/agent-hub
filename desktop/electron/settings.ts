import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ConfigSchema, localTeam, hubHome, loadConfig, userConfigPath } from '../../src/core/index.js';
import type { ConfigSnapshot } from '../src/shared/types.js';

function readRawJson(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getConfigSnapshot(projectDir?: string): ConfigSnapshot {
  const globalPath = userConfigPath();
  const projectPath = projectDir ? join(projectDir, '.agent-hub.json') : null;
  const effective = loadConfig(projectDir);
  const globalRaw = readRawJson(globalPath);
  const projectRaw = projectPath && existsSync(projectPath) ? readRawJson(projectPath) : null;
  return {
    effective,
    projectEffective: loadConfig(projectDir, false),
    team: projectDir ? localTeam(projectDir) : undefined,
    globalEffective: loadConfig(),
    globalRaw,
    projectRaw,
    globalPath,
    projectPath,
  };
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k];
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && prev && typeof prev === 'object' && !Array.isArray(prev)
        ? deepMerge(prev as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}

export function saveConfigLayer(
  scope: 'global' | 'project',
  data: Record<string, unknown>,
  projectDir?: string,
): ConfigSnapshot {
  if (scope === 'project' && !projectDir) {
    throw new Error('请先打开一个项目再保存项目级配置。');
  }

  // Validate merged result against core ConfigSchema before persisting
  const globalBase = scope === 'global' ? data : readRawJson(userConfigPath());
  const projectBase =
    scope === 'project'
      ? data
      : projectDir && existsSync(join(projectDir, '.agent-hub.json'))
        ? readRawJson(join(projectDir, '.agent-hub.json'))
        : {};
  const merged = deepMerge(globalBase, projectBase);
  const globalResult = ConfigSchema.safeParse(globalBase);
  const validated = globalResult.success ? ConfigSchema.safeParse(merged) : globalResult;
  if (!validated.success) {
    const issues = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；');
    throw new Error(`配置校验失败：${issues}`);
  }

  const target = scope === 'global' ? userConfigPath() : join(projectDir!, '.agent-hub.json');
  if (scope === 'project' && Object.keys(data).length === 0) {
    if (existsSync(target)) rmSync(target);
  } else {
    mkdirSync(scope === 'global' ? hubHome() : dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
  return getConfigSnapshot(projectDir);
}
