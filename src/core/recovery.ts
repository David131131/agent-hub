import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hubHome } from './config.js';
import type { RunResult } from './executor.js';
import type { AgentId, Plan } from './types.js';

export interface Checkpoint extends RunResult {
  pid: number;
  overrides?: Record<string, AgentId>;
  worktreeRoot: string;
  phase: string;
  resumeSha?: string;
  ref?: string;
}

// Recover only after the writing process exited. Never attach to a live CLI run.
export function interrupted(runId: string, cwd: string): { plan: Plan; data: Checkpoint } | undefined {
  if (!/^\d{8}-\d{6}-[a-f0-9]+$/.test(runId)) return;
  const dir = join(hubHome(), 'runs', runId);
  if (existsSync(join(dir, 'result.json'))) return;
  try {
    const { cwd: original, plan } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
    if (!original || resolve(cwd) !== resolve(original)) return;
    const data: Checkpoint = JSON.parse(readFileSync(join(dir, 'checkpoint.json'), 'utf8'));
    if (data.runId !== runId || !data.delivery || !Number.isInteger(data.pid) || data.pid <= 0) return;
    try {
      process.kill(data.pid, 0);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return;
    }
    data.delivery.outcome = 'interrupted';
    data.delivery.error = '上次运行中断 · ' + data.phase;
    return { plan, data };
  } catch {
    return;
  }
}
