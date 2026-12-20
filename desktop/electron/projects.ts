import { canonicalPath } from '../../src/core/windowsPaths.js';
import { readNote, saveNote } from '../../src/core/context.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { atomicJson, backupInvalidJson } from '../../src/core/configFiles.js';
import { homedir } from 'node:os';
import { basename, join, parse, resolve, sep } from 'node:path';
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
    if (!data || !Array.isArray(data.recent)) throw new Error('invalid desktop state');
    return {
      recent: Array.isArray(data.recent) ? data.recent : [],
      hidden: Array.isArray(data.hidden) ? data.hidden : [],
      labels: data.labels && typeof data.labels === 'object' ? data.labels : {},
    };
  } catch {
    backupInvalidJson(p, readFileSync(p, 'utf8'));
    return { recent: [], hidden: [], labels: {} };
  }
}

function writeState(state: DesktopState): void {
  mkdirSync(hubHome(), { recursive: true });
  atomicJson(statePath(), state);
}

export function knownProjectPaths() {
  const data = readState();
  const hidden = new Set(data.hidden);
  const paths = new Set(data.recent.map((p) => p.path));
  const root = resolve(expandHome(loadConfig().projectsDir));
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) paths.add(join(root, entry.name));
    }
  } catch {
    /* inaccessible project collection */
  }
  return [...paths].filter((p) => !hidden.has(p));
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

  if (input.context !== undefined) saveNote(normalized, input.context);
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
        parse(normalized).root,
        ...(process.platform === 'win32' ? [process.env.SystemRoot, process.env.ProgramFiles, process.env.LOCALAPPDATA, process.env.APPDATA].filter((p): p is string => !!p) : []),
        resolve(homedir()),
        resolve(join(homedir(), 'Desktop')),
        resolve(join(homedir(), 'Documents')),
        resolve(join(homedir(), 'Downloads')),
        resolve(join(homedir(), 'AgentHub')),
        resolve(hubHome()),
        '/Applications',
        projectsRoot,
      ]);
      const real = existsSync(normalized) ? canonicalPath(normalized) : normalized;
      if (
        [...forbidden].some((p) => p === normalized || real === (existsSync(p) ? canonicalPath(p) : p)) ||
        normalized.slice(parse(normalized).root.length).split(sep).filter(Boolean).length < 2
      ) {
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
    context: readNote(resolved),
  };
}

export async function listProjects(): Promise<ProjectEntry[]> {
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

  for (const path of knownProjectPaths()) {
    if (!seen.has(path) && existsSync(path))
      candidates.push({ path, source: 'projectsDir', lastOpenedAt: recentMap.get(path) });
  }

  const entries = await Promise.all(candidates.map((c) => inspectProject(c.path, c.source, c.lastOpenedAt, runsByCwd)));
  entries.sort((a, b) => {
    const ta = a.lastOpenedAt ?? a.lastRunAt ?? '';
    const tb = b.lastOpenedAt ?? b.lastRunAt ?? '';
    if (ta !== tb) return tb.localeCompare(ta);
    return a.name.localeCompare(b.name);
  });
  return entries;
}
