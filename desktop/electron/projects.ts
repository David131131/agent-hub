import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { expandHome, hubHome, loadConfig } from '../../src/core/index.js';
import { isClean, isGitRepo } from '../../src/core/git.js';
import type { ProjectEntry } from '../src/shared/types.js';
import { listHistoricalRuns } from './runs.js';

interface DesktopState {
  recent: { path: string; lastOpenedAt: string }[];
}

function statePath(): string {
  return join(hubHome(), 'desktop.json');
}

function readState(): DesktopState {
  const p = statePath();
  if (!existsSync(p)) return { recent: [] };
  try {
    const data = JSON.parse(readFileSync(p, 'utf8')) as DesktopState;
    return { recent: Array.isArray(data.recent) ? data.recent : [] };
  } catch {
    return { recent: [] };
  }
}

export function recordRecentProject(dir: string): void {
  const normalized = resolve(expandHome(dir));
  const state = readState();
  const next = [
    { path: normalized, lastOpenedAt: new Date().toISOString() },
    ...state.recent.filter((r) => r.path !== normalized),
  ].slice(0, 20);
  mkdirSync(hubHome(), { recursive: true });
  writeFileSync(statePath(), JSON.stringify({ recent: next }, null, 2) + '\n', 'utf8');
}

export async function inspectProject(
  dir: string,
  source: 'projectsDir' | 'recent',
  lastOpenedAt?: string,
  runsByCwd?: Map<string, { count: number; lastRunAt?: string }>,
): Promise<ProjectEntry> {
  const resolved = resolve(expandHome(dir));
  const repo = await isGitRepo(resolved);
  const clean = repo ? await isClean(resolved) : undefined;
  const runMeta = runsByCwd?.get(resolved);
  return {
    name: basename(resolved),
    path: resolved,
    isGit: repo,
    isClean: clean,
    hasProjectMd: existsSync(join(resolved, 'PROJECT.md')),
    hasLocalConfig: existsSync(join(resolved, '.agent-hub.json')),
    lastOpenedAt,
    runCount: runMeta?.count ?? 0,
    lastRunAt: runMeta?.lastRunAt,
    source,
  };
}

export async function listProjects(): Promise<ProjectEntry[]> {
  const config = loadConfig();
  const projectsRoot = expandHome(config.projectsDir);
  const runs = listHistoricalRuns();
  const runsByCwd = new Map<string, { count: number; lastRunAt?: string }>();
  for (const r of runs) {
    const key = r.cwd ? resolve(expandHome(r.cwd)) : '';
    if (!key) continue;
    const prev = runsByCwd.get(key);
    if (!prev) runsByCwd.set(key, { count: 1, lastRunAt: r.startedAt });
    else prev.count += 1;
  }

  const state = readState();
  const recentMap = new Map(state.recent.map((r) => [r.path, r.lastOpenedAt]));
  const seen = new Set<string>();
  const candidates: { path: string; source: 'projectsDir' | 'recent'; lastOpenedAt?: string }[] = [];

  for (const r of state.recent) {
    if (existsSync(r.path) && !seen.has(r.path)) {
      try {
        if (statSync(r.path).isDirectory()) {
          seen.add(r.path);
          candidates.push({ path: r.path, source: 'recent', lastOpenedAt: r.lastOpenedAt });
        }
      } catch {
        // skip
      }
    }
  }

  if (existsSync(projectsRoot)) {
    try {
      for (const name of readdirSync(projectsRoot)) {
        if (name.startsWith('.')) continue;
        const full = resolve(join(projectsRoot, name));
        if (seen.has(full)) continue;
        try {
          if (statSync(full).isDirectory()) {
            seen.add(full);
            candidates.push({ path: full, source: 'projectsDir', lastOpenedAt: recentMap.get(full) });
          }
        } catch {
          // skip
        }
      }
    } catch {
      // skip
    }
  }

  const entries = await Promise.all(
    candidates.map((c) => inspectProject(c.path, c.source, c.lastOpenedAt, runsByCwd)),
  );
  entries.sort((a, b) => {
    const ta = a.lastOpenedAt ?? a.lastRunAt ?? '';
    const tb = b.lastOpenedAt ?? b.lastRunAt ?? '';
    if (ta !== tb) return tb.localeCompare(ta);
    return a.name.localeCompare(b.name);
  });
  return entries;
}
