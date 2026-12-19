import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expandHome, hubHome } from '../../src/core/index.js';
import type { PersistedWorkspace } from '../src/shared/types.js';

function workspacesDir(): string {
  return join(hubHome(), 'workspaces');
}

function fileFor(projectDir: string): string {
  const normalized = resolve(expandHome(projectDir));
  const hash = createHash('sha1').update(normalized).digest('hex').slice(0, 16);
  return join(workspacesDir(), `${hash}.json`);
}

function sanitizeWorkspace(ws: PersistedWorkspace): PersistedWorkspace {
  // Keep file sizes bounded even after long runs.
  const messages = (ws.messages ?? []).slice(-120).map((m) => ({
    ...m,
    planDecision: m.planDecision === 'running' ? 'executed' as const : m.planDecision,
    meetingLive: undefined, // Never persist transient "live speaking" state across restarts.
  }));
  const liveTasks = (ws.liveTasks ?? []).map((t) => ({
    ...t,
    output: t.output.length > 25_000 ? t.output.slice(-25_000) : t.output,
    status: t.status === 'running' || t.status === 'queued' ? ('failed' as const) : t.status,
    error: t.status === 'running' || t.status === 'queued' ? '上次运行中断，请查看项目历史并从检查点恢复。' : t.error,
  }));
  return {
    ...ws,
    messages,
    liveTasks,
    lead: ws.lead
      ? {
          sessionId: ws.lead.sessionId,
          activeAgent: ws.lead.activeAgent,
          totalCostUsd: ws.lead.totalCostUsd,
          history: (ws.lead.history ?? []).slice(-40),
        }
      : undefined,
  };
}

export function loadWorkspace(projectDir: string): PersistedWorkspace | null {
  const p = fileFor(projectDir);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as PersistedWorkspace;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveWorkspace(projectDir: string, data: PersistedWorkspace): void {
  mkdirSync(workspacesDir(), { recursive: true });
  const clean = sanitizeWorkspace(data);
  const path = fileFor(projectDir);
  writeFileSync(path + '.tmp', JSON.stringify(clean, null, 2) + '\n', 'utf8');
  renameSync(path + '.tmp', path);
}

export function clearWorkspace(projectDir: string): void {
  const p = fileFor(projectDir);
  if (existsSync(p)) rmSync(p);
}
