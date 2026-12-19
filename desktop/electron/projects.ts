import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { expandHome, hubHome, loadConfig } from '../../src/core/index.js';
import { isClean, isGitRepo } from '../../src/core/git.js';
import type { DeleteProjectResult, ProjectEntry, UpdateProjectInput } from '../src/shared/types.js';
import { listHistoricalRuns } from './runs.js';

interface DesktopState {
  recent: { path: string; lastOpenedAt: string }[];
  hidden?: string[];
  labels?: Record<string, string>;
}

function statePath(): string {
  return join(hubHome(), 'desktop.json');
}

function readState(): DesktopState {
  const p = statePath();
  if (!existsSync(p)) return { recent: [], hidden: [], labels: {} };
  try {
    const data = JSON.parse(readFileSync(p, 'utf8')) as DesktopState;
    return {
      recent: Array.isArray(data.recent) ? data.recent : [],
      hidden: Array.isArray(data.hidden) ? data.hidden : [],
      labels: data.labels && typeof data.labels === 'object' ? data.labels : {},
    };
  } catch {
    return { recent: [], hidden: [], labels: {} };
  }
}

function writeState(state: DesktopState): void {
  mkdirSync(hubHome(), { recursive: true });
  writeFileSync(statePath(), JSON.stringify(state, null, 2) + '\n', 'utf8');
}

export function recordRecentProject(dir: string): void {
  const normalized = resolve(expandHome(dir));
  const state = readState();
  const nextRecent = [
    { path: normalized, lastOpenedAt: new Date().toISOString() },
    ...state.recent.filter((r) => r.path !== normalized),
  ].slice(0, 20);
  const nextHidden = (state.hidden ?? []).filter((h) => h !== normalized);
  writeState({ ...state, recent: nextRecent, hidden: nextHidden });
}

export function updateProjectMeta(input: UpdateProjectInput): string {
  const normalized = resolve(expandHome(input.dir));
  if (!existsSync(normalized) || !statSync(normalized).isDirectory()) {
    throw new Error(`目录不存在：${normalized}`);
  }
  const state = readState();
  const labels = { ...(state.labels ?? {}) };
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('项目名称不能为空');
    labels[normalized] = trimmed;
  }
  writeState({ ...state, labels });

  if (input.context !== undefined) {
    const mdPath = join(normalized, 'PROJECT.md');
    const title = labels[normalized] ?? basename(normalized);
    const body = input.context.trim();
    writeFileSync(mdPath, `# ${title}\n\n${body}\n`, 'utf8');
  }
  return normalized;
}

export function removeProjectEntry(
  dir: string,
  moveToTrash: boolean,
  trashFn: (target: string) => Promise<void>,
): Promise<DeleteProjectResult> {
  return (async () => {
    const normalized = resolve(expandHome(dir));
    const config = loadConfig();
    const projectsRoot = resolve(expandHome(config.projectsDir));

    if (moveToTrash) {
      // Safety guard against trashing root, home, Desktop, Applications, or projectsDir itself.
      const forbidden = new Set([
        '/',
        resolve(homedir()),
        resolve(join(homedir(), 'Desktop')),
        resolve(join(homedir(), 'Documents')),
        '/Applications',
        projectsRoot,
      ]);
      if (forbidden.has(normalized) || normalized.split('/').filter(Boolean).length < 2) {
        throw new Error(`出于安全考虑，不允许将此目录移至废纸篓：${normalized}`);
      }
      if (existsSync(normalized)) {
        await trashFn(normalized);
      }
    }

    const state = readState();
    const nextRecent = state.recent.filter((r) => r.path !== normalized);
    const nextLabels = { ...(state.labels ?? {}) };
    delete nextLabels[normalized];
    const hiddenSet = new Set(state.hidden ?? []);
    if (!moveToTrash && existsSync(normalized)) {
      hiddenSet.add(normalized);
    } else {
      hiddenSet.delete(normalized);
    }
    writeState({ recent: nextRecent, hidden: [...hiddenSet], labels: nextLabels });
    return { removed: true, trashed: moveToTrash };
  })();
}

function readProjectContextText(dir: string): string | undefined {
  const mdPath = join(dir, 'PROJECT.md');
  if (!existsSync(mdPath)) return undefined;
  try {
    const raw = readFileSync(mdPath, 'utf8');
    // Strip leading `# Title` line so the edit form shows clean body context.
    return raw.replace(/^#\s+[^\n]*\n+/, '').trim();
  } catch {
    return undefined;
  }
}

export async function inspectProject(
  dir: string,
  source: 'projectsDir' | 'recent',
  lastOpenedAt?: string,
  runsByCwd?: Map<string, { count: number; lastRunAt?: string }>,
): Promise<ProjectEntry> {
  const resolved = resolve(expandHome(dir));
  const state = readState();
  const repo = await isGitRepo(resolved);
  const clean = repo ? await isClean(resolved) : undefined;
  const runMeta = runsByCwd?.get(resolved);
  return {
    name: state.labels?.[resolved] ?? basename(resolved),
    path: resolved,
    isGit: repo,
    isClean: clean,
    hasProjectMd: existsSync(join(resolved, 'PROJECT.md')),
    hasLocalConfig: existsSync(join(resolved, '.agent-hub.json')),
    lastOpenedAt,
    runCount: runMeta?.count ?? 0,
    lastRunAt: runMeta?.lastRunAt,
    source,
    context: readProjectContextText(resolved),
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
  const hiddenSet = new Set(state.hidden ?? []);
  const recentMap = new Map(state.recent.map((r) => [r.path, r.lastOpenedAt]));
  const seen = new Set<string>();
  const candidates: { path: string; source: 'projectsDir' | 'recent'; lastOpenedAt?: string }[] = [];

  for (const r of state.recent) {
    if (hiddenSet.has(r.path)) continue;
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
        if (seen.has(full) || hiddenSet.has(full)) continue;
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
