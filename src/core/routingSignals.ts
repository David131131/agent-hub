import { matchesRunProject, projectIdentity } from './projectIdentity.js';
import { remainingQuota } from './quotaCache.js';
export { remainingQuota, saveQuotaSnapshot } from './quotaCache.js';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hubHome, type HubConfig } from './config.js';
import { transientFailure } from './retry.js';
import { isQuotaOrRateLimitError } from './quota.js';
import type { RunResult } from './executor.js';
import type { AgentNumbers, RoutingSignals, TaskHistory } from './router.js';
import { isAgentId, TASK_TYPES, type AgentId } from './types.js';

/** Only count attributable worker outcomes, never other projects, cancellations or infrastructure failures. */
export async function projectHistory(cwd: string): Promise<RoutingSignals['history']> {
  const history: NonNullable<RoutingSignals['history']> = {};
  const times = new Map<TaskHistory, number[]>();
  const root = join(hubHome(), 'runs');
  const dirs = await readdir(root).catch(() => []);
  const identity = projectIdentity(cwd);
  let completed = 0;
  for (const dir of dirs.sort().reverse().slice(0, 150)) {
    try {
      const planFile = join(root, dir, 'plan.json');
      const data = JSON.parse(await readFile(planFile, 'utf8'));
      if (typeof data?.cwd !== 'string' || resolve(data.cwd) !== resolve(cwd)) continue;
      if (!matchesRunProject(identity, planFile, data.projectKey)) continue;
      const run: RunResult = JSON.parse(await readFile(join(root, dir, 'result.json'), 'utf8'));
      if (
        !Array.isArray(run.results) ||
        run.delivery?.outcome === 'pending' ||
        run.delivery?.outcome === 'discarded' ||
        run.delivery?.outcome === 'reverted' ||
        run.delivery?.outcome === 'cancelled' ||
        run.delivery?.outcome === 'interrupted'
      )
        continue;
      for (const r of run.results) {
        if (!r?.task || !TASK_TYPES.includes(r.task.type) || !isAgentId(r.agent)) continue;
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
        if (r.ok) {
          count.ok++;
          if (!r.handoffHistory?.length && !r.retries?.length && Number.isFinite(r.durationMs) && r.durationMs > 0) {
            const samples = times.get(count) ?? [];
            samples.push(r.durationMs);
            times.set(count, samples);
          }
        }
      }
      if (++completed >= 30) break;
    } catch {
      // Older, incomplete and corrupt run records do not prevent a new run.
    }
  }
  for (const [count, samples] of times) {
    if (samples.length < 3) continue;
    samples.sort((a, b) => a - b);
    const mid = Math.floor(samples.length / 2);
    count.medianMs = samples.length % 2 ? samples[mid] : Math.round((samples[mid - 1] + samples[mid]) / 2);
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
