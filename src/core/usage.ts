import { HUB_TURN_LIMIT, isLocalAgent, type AgentId } from './registry.js';
import type { HubConfig } from './config.js';
import type { PlannedTask, TaskType } from './types.js';

export const WORK_MODES = ['economy', 'balanced', 'quality', 'local-first', 'local-only'] as const;
export type WorkMode = (typeof WORK_MODES)[number];
/** Optional provider fields. A missing number is never equivalent to zero. */
export interface TokenUsage {
  scope: 'turn' | 'request' | 'delta' | 'unknown';
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  cacheInInput?: boolean;
  reasoningInOutput?: boolean;
}
export const LEAD_MODES = ['smart','economy','deep','manual'] as const;
export interface UsageSettings {
  /** Project-scoped planning preference. Never changes worker permissions. */
  leadMode?: (typeof LEAD_MODES)[number];
  /** Default alert for a single Lead delegation, zero disables the alert. */
  tokenAlert?: number;
  /** Desktop opt-in. Use the verified report for clean single-task deliveries. */
  localReport?: boolean;
  mode: WorkMode;
  dailyLimit: number;
  lightAgent?: AgentId;
}
export const DEFAULT_USAGE: UsageSettings = { mode: 'balanced', dailyLimit: 0 };
export const USAGE_KINDS = [
  'tool-test',
  'lead',
  'consultation',
  'meeting',
  'task',
  'adaptive',
  'repair',
  'conflict',
  'review',
  'direct',
  'media',
] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];
export type UsagePeriod = 'today' | 'week' | 'month';
export interface UsageTag {
  /** Opaque comparison key for a specifically configured model, never a credential. */
  modelKey?: string;
  grantId?: string;
  demandId?: string;
  /** A delegated repair still uses kind=task for the worker's dispatch guard. */
  phase?: 'development' | 'repair' | 'verification';
  /** The Hub loop completed a check after a write before this model request. */
  afterHubCheck?: true;
  continuation?: 'native' | 'history' | 'fresh' | 'steer';
  contextChars?: { prompt?: number; system?: number; summary?: number; references?: number; instructions?: number; attachments?: number };
  kind: UsageKind;
  taskId?: string;
  taskType?: TaskType;
  runId?: string;
  retry?: boolean;
  handoff?: boolean;
}
export interface UsageRecord extends UsageTag {
  /** Derived at read time only. A started record alone may be left over after a crash. */
  inFlight?: boolean;
  tokenUsage?: TokenUsage;
  agent: AgentId;
  start: number;
  duration?: number;
  tokens?: number;
  result: 'started' | 'ok' | 'failed' | 'cancelled';
}
export interface UsageReport {
  modelKeys?: Partial<Record<AgentId, string>>;
  settings: UsageSettings;
  records: UsageRecord[];
  projects: { path: string; calls: number; tokens?: number; reported: number }[];
  today: number;
  incomplete?: boolean;
  settingsInvalid?: boolean;
}

export function periodStart(period: UsagePeriod, now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === 'week') d.setDate(d.getDate() - 6);
  if (period === 'month') d.setDate(1);
  return d.getTime();
}
export function usageTotals(rows: UsageRecord[]) {
  let reported = 0,
    tokens = 0;
  for (const r of rows)
    if (r.tokens !== undefined) {
      reported++;
      tokens += r.tokens;
    }
  return { calls: rows.length, reported, tokens: reported ? tokens : undefined };
}

export type UsageStage = UsageKind | 'retry' | 'handoff';

// A retry on the replacement agent has both flags. Partition dispatches, not tasks:
// multiple calls with the same task ID (including assistance) can all incur usage.
export function usageStages(rows: UsageRecord[]) {
  const groups = new Map<UsageStage, UsageRecord[]>();
  for (const row of rows) {
    const stage = row.retry ? 'retry' : row.handoff ? 'handoff' : row.kind;
    const group = groups.get(stage);
    if (group) group.push(row);
    else groups.set(stage, [row]);
  }
  const total = usageTotals(rows).tokens;
  return Array.from(groups, ([stage, records]) => {
    const totals = usageTotals(records);
    const share = total && totals.tokens !== undefined ? totals.tokens / total : undefined;
    return { stage, ...totals, share };
  }).sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || b.calls - a.calls);
}

// Re-entering a task may be intentional (for example, resuming after sign-in).
// Only group records with the same run and task IDs; never compare or persist prompts.
export function repeatedTasks(rows: UsageRecord[]) {
  const keys = new Set<string>();
  return rows.filter((r) => {
    if (r.kind !== 'task' || !r.runId || !r.taskId) return false;
    const key = JSON.stringify([r.runId, r.taskId]);
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  });
}

// Presets are applied to one runtime only. Never overwrite the user's project config.
export function applyUsageSettings(config: HubConfig, settings: UsageSettings, ready?: Set<AgentId>): HubConfig {
  const { mode, lightAgent } = settings;
  if (mode === 'balanced') return config;
  if (mode === 'local-only' || mode === 'local-first') {
    const strict = mode === 'local-only';
    const local = config.enabledAgents.filter(isLocalAgent);
    const usable = (id: AgentId) => local.includes(id) && (!ready || ready.has(id));
    const first = [config.lead, ...local].find(usable) ?? (strict ? local[0] : undefined);
    return {
      ...config,
      workMode: mode,
      enabledAgents: strict ? (local as HubConfig['enabledAgents']) : config.enabledAgents,
      lead: first ?? config.lead,
      reviewer: usable(config.reviewer) ? config.reviewer : first ?? config.reviewer,
      fallbackOrder: strict ? [...local] : [...new Set([...local, ...config.fallbackOrder])],
    };
  }
  const economy = mode === 'economy';
  const rounds = config.verification.maxRepairRounds;
  return {
    ...config,
    workMode: mode,
    lightAgent: economy && lightAgent && config.enabledAgents.includes(lightAgent) ? lightAgent : undefined,
    compactContext: economy,
    verification: { ...config.verification, maxRepairRounds: !rounds ? 0 : economy ? Math.min(1, rounds) : 3 },
  };
}

type Range = [number, number];
export interface Forecast {
  calls: Range;
  duration?: Range;
  tokens?: Range;
}
function band(values: number[]): Range | undefined {
  if (values.length < 3) return;
  const sorted = values.slice(-40).sort((a, b) => a - b);
  return [sorted[Math.floor((sorted.length - 1) * 0.25)], sorted[Math.ceil((sorted.length - 1) * 0.75)]];
}
export function forecastPlan(
  waves: PlannedTask[][],
  slots: number,
  assigned: (id: string) => AgentId | undefined,
  records: UsageRecord[],
  config: HubConfig,
  adaptive: boolean,
  modelKeys?: Partial<Record<AgentId, string>>,
): Forecast {
  // This is a baseline for the pending work, excluding retries, external checks and human wait time.
  // A successful Hub task needs at least a tool request and a final model reply.
  const hubCount = waves.flat().filter(task => {
    const member = assigned(task.id);
    return member && config.hubWorkers?.includes(member);
  }).length;
  const calls = waves.flat().length + hubCount + Number(config.review);
  const extra = adaptive ? Math.min(config.adaptivePlanning.maxReviews, Math.max(0, waves.length - 1)) : 0;
  const result: Forecast = { calls: [calls, calls + extra + hubCount * (HUB_TURN_LIMIT - 2)] };
  // Historical Hub rows measure individual turns. They are not task samples.
  if (hubCount) return result;
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 29);
  const recent = records.filter((r) => r.start >= cutoff.getTime());
  const sample = (kind: UsageKind, agent: AgentId | undefined, type?: TaskType) => {
    const rows = recent.filter(
      (r) =>
        r.result === 'ok' &&
        r.kind === kind &&
        r.taskType === type &&
        agent &&
        r.agent === agent &&
        (!modelKeys || (!!modelKeys[agent] && r.modelKey === modelKeys[agent] && r.continuation === 'fresh')) &&
        r.tokenUsage?.scope !== 'unknown' &&
        !r.grantId &&
        !r.retry &&
        !r.handoff,
    );
    return {
      tokens: band(rows.flatMap((r) => (r.tokens === undefined ? [] : [r.tokens]))),
      duration: band(rows.flatMap((r) => (r.duration === undefined ? [] : [r.duration]))),
    };
  };
  const batches = waves.map((w) => w.map((task) => sample('task', assigned(task.id), task.type)));
  if (config.review) batches.push([sample('review', config.reviewer)]);
  // Optional re-plans, conflict resolution and repairs are not part of the baseline.
  const all = batches.flat();
  if (all.length && all.every((s) => s.tokens)) {
    result.tokens = [0, 0];
    for (const s of all) for (const k of [0, 1] as const) result.tokens[k] += s.tokens![k];
  }
  if (all.length && all.every((s) => s.duration)) {
    result.duration = [0, 0];
    for (const wave of batches)
      for (const k of [0, 1] as const) {
        const lanes = Array<number>(Math.max(1, Math.min(wave.length, slots))).fill(0);
        for (const s of wave) lanes[lanes.indexOf(Math.min(...lanes))] += s.duration![k];
        result.duration[k] += Math.max(...lanes);
      }
  }
  return result;
}
