import { engineViews } from '../../src/core/engine/grants.js';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, localTeam, loadConfig, projectConfig, userConfigPath } from '../../src/core/config.js';
import { atomicJson, checkConfigInput, deepMerge, readJson } from '../../src/core/configFiles.js';
import type { ConfigSnapshot } from '../src/shared/types.js';

export function getConfigSnapshot(projectDir?: string): ConfigSnapshot {
  const globalPath = userConfigPath();
  const project = projectDir ? projectConfig(projectDir) : undefined;
  const effective = loadConfig(projectDir);
  return {
    effective,
    engines: projectDir ? engineViews(effective) : undefined,
    projectEffective: loadConfig(projectDir, false),
    team: projectDir ? localTeam(projectDir) : undefined,
    projectTrust: project?.trust,
    globalEffective: loadConfig(),
    globalRaw: readJson(globalPath),
    projectRaw: project?.raw ?? null,
    globalPath,
    projectPath: projectDir ? join(projectDir, '.agent-hub.json') : null,
  };
}

export function saveConfigLayer(
  scope: 'global' | 'project',
  data: Record<string, unknown>,
  projectDir?: string,
): ConfigSnapshot {
  if (scope !== 'global' && scope !== 'project') throw new Error('无效的配置范围。');
  if (scope === 'project' && !projectDir) throw new Error('请先打开一个项目再保存项目级配置。');
  checkConfigInput(data);
  // Re-read before writing. Never overwrite unreadable JSON or follow repository symlinks.
  const current = readJson(userConfigPath());
  const project = projectDir ? projectConfig(projectDir) : undefined;
  const globalBase = scope === 'global' ? data : current;
  const merged = deepMerge(globalBase, scope === 'project' ? data : (project?.effective ?? {}));
  for (const input of [globalBase, merged]) {
    const check = ConfigSchema.safeParse(input);
    if (!check.success)
      throw new Error('配置校验失败 ' + check.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，'));
  }
  if (Buffer.byteLength(JSON.stringify(data, null, 2) + '\n') > 1024 * 1024) throw new Error('配置过大。');
  const target = scope === 'global' ? userConfigPath() : join(projectDir!, '.agent-hub.json');
  if (scope === 'project' && !Object.keys(data).length) {
    if (existsSync(target)) rmSync(target);
  } else atomicJson(target, data);
  return getConfigSnapshot(projectDir);
}
