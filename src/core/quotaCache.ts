import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubHome, type HubConfig } from './config.js';
import type { AgentNumbers } from './router.js';
import { AGENT_IDS, isProvider, providerId, type AgentId } from './types.js';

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
    .update(JSON.stringify(AGENT_IDS.flatMap((id) => {
      const agent = config.agents[id];
      return 'bin' in agent ? [agent.bin] : [];
    })))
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
    if (!window || !isProvider(window.id)) continue;
    const { id, percent, reset } = window;
    if (reset !== undefined && (!Number.isFinite(reset) || reset <= now)) continue;
    if (Number.isFinite(percent) && percent >= 0 && percent <= 100)
      remaining[id] = Math.min(remaining[id] ?? 100, percent);
  }
  for (const id of config.enabledAgents) {
    const percent = remaining[providerId(id)];
    if (percent !== undefined) remaining[id] = percent;
  }
  return remaining;
}
