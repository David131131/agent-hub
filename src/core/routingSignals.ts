import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hubHome, type HubConfig } from './config.js';
import { transientFailure } from './retry.js';
import { isQuotaOrRateLimitError } from './quota.js';
import type { RunResult } from './executor.js';
import type { AgentNumbers, RoutingSignals } from './router.js';
import { AGENT_IDS, TASK_TYPES, type AgentId } from './types.js';

interface QuotaReading {
  id: AgentId;
  available: boolean;
  note?: string;
  buckets: { window: string; remainingFraction: number; resetTime?: string }[];
}

interface Snapshot {
  at: number;
  windows: { id: AgentId; percent: number; reset?: number }[];
}

function quotaPath(config: HubConfig) {
  const key = createHash('sha256')
    .update(JSON.stringify(AGENT_IDS.map((id) => config.agents[id].bin)))
    .digest('hex')
    .slice(0, 16);
  return join(hubHome(), `routing-quota-${key}.json`);
}

/** Reuse the desktop panel's readings in the CLI. Do not store account details or raw provider replies. */
export function saveQuotaSnapshot(config: HubConfig, quotas: QuotaReading[], at = Date.now()) {
  const windows: Snapshot['windows'] = [];
  for (const q of quotas) {
    if (!q.available || q.note) continue;
    for (const b of q.buckets) {
      if (b.window !== 'weekly' && b.window !== '5h') continue;
      const value = b.remainingFraction;
      if (!Number.isFinite(value) || value < 0 || value > 1) continue;
      const reset = b.resetTime ? Date.parse(b.resetTime) : undefined;
      if (reset !== undefined && (!Number.isFinite(reset) || reset <= at)) continue;
      windows.push({ id: q.id, percent: value * 100, reset });
    }
  }
  try {
    const path = quotaPath(config);
    if ((readSnapshot(config)?.at ?? 0) > at) return;
    mkdirSync(hubHome(), { recursive: true });
    const tmp = path + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify({ at, windows }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // A read-only home must not disable the usage panel.
  }
}

function readSnapshot(config: HubConfig): Snapshot | undefined {
  try {
    return JSON.parse(readFileSync(quotaPath(config), 'utf8'));
  } catch {
    return undefined;
  }
}

export function remainingQuota(config: HubConfig, now = Date.now()): AgentNumbers {
  const data = readSnapshot(config);
  const remaining: AgentNumbers = {};
  if (!data || !Number.isFinite(data.at) || data.at > now || now - data.at >= 120_000 || !Array.isArray(data.windows))
    return remaining;
  for (const window of data.windows) {
    if (!window || !AGENT_IDS.includes(window.id)) continue;
    const { id, percent, reset } = window;
    if (reset !== undefined && (!Number.isFinite(reset) || reset <= now)) continue;
    if (Number.isFinite(percent) && percent >= 0 && percent <= 100)
      remaining[id] = Math.min(remaining[id] ?? 100, percent);
  }
  return remaining;
}

/** Only count attributable worker outcomes, never other projects, cancellations or infrastructure failures. */
export async function projectHistory(cwd: string): Promise<RoutingSignals['history']> {
  const history: NonNullable<RoutingSignals['history']> = {};
  const root = join(hubHome(), 'runs');
  const dirs = await readdir(root).catch(() => []);
  let completed = 0;
  for (const dir of dirs.sort().reverse().slice(0, 150)) {
    try {
      const data = JSON.parse(await readFile(join(root, dir, 'plan.json'), 'utf8'));
      if (typeof data?.cwd !== 'string' || resolve(data.cwd) !== resolve(cwd)) continue;
      const run: RunResult = JSON.parse(await readFile(join(root, dir, 'result.json'), 'utf8'));
      if (
        !Array.isArray(run.results) ||
        run.delivery?.outcome === 'cancelled' ||
        run.delivery?.outcome === 'interrupted'
      )
        continue;
      for (const r of run.results) {
        if (!r?.task || !TASK_TYPES.includes(r.task.type) || !AGENT_IDS.includes(r.agent)) continue;
        if (r.status === 'failed' && r.ok === false) {
          if (!r.check && !(r.durationMs > 0)) continue;
          if (
            transientFailure(r.error) ||
            isQuotaOrRateLimitError(r.error, r.text) ||
            /unauthori[sz]ed|authenticat|login|sign in|ENOENT|EACCES|登录|鉴权/i.test(r.error ?? '')
          )
            continue;
        } else if (r.status !== 'done' || r.ok !== true) continue;
        const byAgent = (history[r.task.type] ??= {});
        const count = (byAgent[r.agent] ??= { ok: 0, total: 0 });
        count.total++;
        if (r.ok) count.ok++;
      }
      if (++completed >= 30) break;
    } catch {
      // Older, incomplete and corrupt run records do not prevent a new run.
    }
  }
  return history;
}

/** Shared by all projects in a desktop process. Reservations precede async worktree setup. */
export class RoutingPool {
  private active: AgentNumbers = {};

  signals(config: HubConfig, history?: RoutingSignals['history']): RoutingSignals {
    return config.smartRouting.enabled
      ? { active: { ...this.active }, history, remaining: remainingQuota(config) }
      : {};
  }

  async snapshot(cwd: string, config: HubConfig) {
    const { enabled, useHistory } = config.smartRouting;
    return this.signals(config, enabled && useHistory ? await projectHistory(cwd) : undefined);
  }

  reserve(id: AgentId) {
    this.active[id] = (this.active[id] ?? 0) + 1;
    return () => {
      const left = (this.active[id] ?? 0) - 1;
      if (left <= 0) delete this.active[id];
      else this.active[id] = left;
    };
  }
}
