import { canonicalPath } from '../../src/core/windowsPaths.js';
import { projectKey } from '../../src/core/projectIdentity.js';
import { readNote, saveNote } from '../../src/core/context.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { atomicJson, backupInvalidJson } from '../../src/core/configFiles.js';
import { homedir } from 'node:os';
import { basename, join, parse, resolve, sep } from 'node:path';
import { expandHome, hubHome, loadConfig } from '../../src/core/index.js';
import { isClean, isGitRepo } from '../../src/core/git.js';
import type { HistoryRow } from '../src/shared/history.js';
import type { DeleteProjectResult, ProjectEntry, UpdateProjectInput } from '../src/shared/types.js';
import { listHistoricalRuns } from './runs.js';

interface DesktopState {
  recent: { path: string; lastOpenedAt: string }[];
  imported: string[];
  hidden: string[];
  labels: Record<string, string>;
  labelIds: Record<string, string>;
}

// The path is already the label key. Also bind it to the same filesystem fields
// as the project store so that replacing a directory cannot transfer its name.
function folderId(path: string, legacySavedAt?: bigint) {
  try {
    const info = statSync(path, { bigint: true });
    if (!info.isDirectory()) return;
    if (legacySavedAt !== undefined && (info.birthtimeNs <= 0n || info.birthtimeNs > legacySavedAt)) return;
    return [info.dev, info.ino, info.birthtimeNs].join('/');
  } catch {
    return;
  }
}

function statePath(): string {
  return join(hubHome(), 'desktop.json');
}

function readState(): DesktopState {
  const p = statePath();
  if (!existsSync(p)) return { recent: [], imported: [], hidden: [], labels: {}, labelIds: {} };
  try {
    const data = JSON.parse(readFileSync(p, 'utf8')) as DesktopState;
    if (!data || !Array.isArray(data.recent)) throw new Error('invalid desktop state');
    const recent = data.recent.filter(r => typeof r?.path === 'string' && typeof r.lastOpenedAt === 'string');
    // Seed older installations before the next open can evict an entry from recent.
    const imported = new Set<string>(Array.isArray(data.imported) ? data.imported.filter(p => typeof p === 'string') : []);
    for (const { path } of recent) imported.add(path);
    const labels = data.labels && typeof data.labels === 'object' ? data.labels : {};
    let labelIds = data.labelIds;
    if (!labelIds || typeof labelIds !== 'object') {
      labelIds = {};
      // Migrate before writing desktop.json again. Its new timestamp must not
      // make an old alias look like it belonged to a replacement folder.
      const savedAt = statSync(p, { bigint: true }).mtimeNs;
      for (const path of Object.keys(labels)) {
        const id = folderId(path, savedAt);
        if (id) labelIds[path] = id;
      }
    }
    return {
      recent,
      imported: [...imported],
      hidden: Array.isArray(data.hidden) ? data.hidden : [],
      labels,
      labelIds,
    };
  } catch {
    backupInvalidJson(p, readFileSync(p, 'utf8'));
    return { recent: [], imported: [], hidden: [], labels: {}, labelIds: {} };
  }
}

function writeState(state: DesktopState): void {
  mkdirSync(hubHome(), { recursive: true });
  atomicJson(statePath(), state);
}

export function knownProjectPaths() {
  return projectPaths(readState());
}

function projectPaths(data: DesktopState) {
  const hidden = new Set(data.hidden);
  const paths = new Set(data.imported);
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

// Opening a folder only registers it. The last selected project is restored
// independently of the ordering of completed conversations.
export function registerProject(dir: string): string | undefined {
  const normalized = resolve(expandHome(dir));
  const state = readState();
  const imported = state.imported.includes(normalized);
  if (!imported || state.hidden.includes(normalized)) {
    if (!imported) state.imported.push(normalized);
    writeState({ ...state, hidden: state.hidden.filter(path => path !== normalized) });
  }
  return state.recent.find(row => row.path === normalized)?.lastOpenedAt;
}

export function recordRecentProject(dir: string, sampleName?: string): void {
  const normalized = resolve(expandHome(dir));
  const state = readState();
  const nextRecent = [
    { path: normalized, lastOpenedAt: new Date().toISOString() },
    ...state.recent.filter((r) => r.path !== normalized),
  ].slice(0, 20);
  const nextHidden = state.hidden.filter((h) => h !== normalized);
  if (!state.imported.includes(normalized)) state.imported.push(normalized);
  if (sampleName) {
    const id = folderId(normalized);
    if (id) {
      state.labels[normalized] = sampleName;
      state.labelIds[normalized] = id;
    }
  }
  writeState({ ...state, recent: nextRecent, hidden: nextHidden });
}

export function updateProjectMeta(input: UpdateProjectInput): string {
  const normalized = resolve(expandHome(input.dir));
  if (!existsSync(normalized) || !statSync(normalized).isDirectory()) {
    throw new Error(`目录不存在：${normalized}`);
  }
  const state = readState();
  const labels = { ...state.labels };
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('项目名称不能为空');
    const id = folderId(normalized);
    if (!id) throw new Error('项目目录已变更，请重新打开。');
    state.labelIds[normalized] = id;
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
    const nextLabels = { ...state.labels };
    delete nextLabels[normalized];
    delete state.labelIds[normalized];
    const hiddenSet = new Set(state.hidden);
    if (!moveToTrash && existsSync(normalized)) {
      hiddenSet.add(normalized);
    } else {
      hiddenSet.delete(normalized);
    }
    const imported = state.imported.filter(path => path !== normalized);
    writeState({ ...state, recent: nextRecent, imported, hidden: [...hiddenSet], labels: nextLabels });
    return { removed: true, trashed: moveToTrash };
  })();
}

export async function inspectProject(
  dir: string,
  source: 'projectsDir' | 'recent',
  lastOpenedAt?: string,
  runsByCwd?: Map<string, { count: number; lastRunAt?: string }>,
  state = readState(),
  detail: 'full' | 'metadata' | 'index' = 'full',
): Promise<ProjectEntry> {
  const resolved = resolve(expandHome(dir));
  const repo = detail === 'full' && await isGitRepo(resolved);
  const clean = repo ? await isClean(resolved) : undefined;
  const runMeta = runsByCwd?.get(resolved);
  const label = state.labels[resolved];
  const id = state.labelIds[resolved];
  let key: string | undefined;
  try {
    key = projectKey(resolved);
  } catch {
    // A removable project can disappear while Git is being inspected.
  }
  return {
    name: typeof label === 'string' && id && id === folderId(resolved) ? label : basename(resolved),
    path: resolved,
    projectKey: key,
    ...(detail !== 'full' && { gitState: 'unchecked' as const }),
    isGit: repo,
    isClean: clean,
    hasProjectMd: existsSync(join(resolved, 'PROJECT.md')),
    hasLocalConfig: existsSync(join(resolved, '.agent-hub.json')),
    lastOpenedAt,
    runCount: runMeta?.count ?? 0,
    lastRunAt: runMeta?.lastRunAt,
    source,
    context: detail === 'index' ? undefined : readNote(resolved),
  };
}

// Pass the same full, newest-first snapshot used by the history view for a combined refresh.
export async function listProjects(
  runs: readonly HistoryRow[] = listHistoricalRuns(), detail: 'full' | 'metadata' | 'index' = 'full',
): Promise<ProjectEntry[]> {
  const runsByCwd = new Map<string, { count: number; lastRunAt?: string }>();
  for (const r of runs) {
    if (r.previousProject) continue;
    const key = r.cwd ? resolve(expandHome(r.cwd)) : '';
    if (!key) continue;
    const prev = runsByCwd.get(key);
    if (!prev) runsByCwd.set(key, { count: 1, lastRunAt: r.startedAt });
    else prev.count += 1;
  }

  const state = readState();
  const recent = new Map(state.recent.map(r => [r.path, r.lastOpenedAt]));
  const imported = new Set(state.imported);
  const candidates = projectPaths(state).filter(path => {
    try {
      return statSync(path).isDirectory();
    } catch {
      // A removable drive may be unavailable. Keep its registration for next time.
      return false;
    }
  });
  const entries: ProjectEntry[] = [];
  // Imported projects are no longer capped at 20. Bound concurrent Git subprocesses.
  for (let i = 0; i < candidates.length; i += 8) {
    const batch = candidates.slice(i, i + 8).map(path =>
      inspectProject(path, imported.has(path) ? 'recent' : 'projectsDir', recent.get(path), runsByCwd, state, detail),
    );
    entries.push(...await Promise.all(batch));
  }
  // Use the same order for the initial index and later refreshes. A run
  // starting (or loading its metadata) isn't a completed reply.
  const position = new Map(state.recent.map((row, i) => [row.path, i]));
  entries.sort((a, b) =>
    (position.get(a.path) ?? position.size) - (position.get(b.path) ?? position.size) ||
    a.name.localeCompare(b.name));
  return entries;
}
