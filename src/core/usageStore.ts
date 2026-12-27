import { demand } from './leadSkills/index.js';
import { createHash } from 'node:crypto';
import type { HubConfig } from './config.js';
import { isLocalAgent, supportsRole, modelSettings } from './registry.js';
import { workerSlot } from './consultationSlots.js';
import { requireConnection, pausedStatus, providerPaused } from './providerAccess.js';
import { projectKey, assertProject } from './projectIdentity.js';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { AdapterMap, AgentAdapter } from './adapters/index.js';
import { atomicJson, hubHome } from './configFiles.js';
import { isAgentId, TASK_TYPES, type AgentId, type AgentRunResult } from './types.js';
import {
  DEFAULT_USAGE,
  WORK_MODES,
  LEAD_MODES,
  USAGE_KINDS,
  periodStart,
  usageTotals,
  type UsageSettings,
  type UsageTag,
  type UsageRecord,
  type UsagePeriod,
  type UsageReport,
} from './usage.js';

const member = z.custom<AgentId>((v) => typeof v === 'string' && isAgentId(v));
export const settingsSchema = z
  .object({
    mode: z.enum(WORK_MODES),
    leadMode: z.enum(LEAD_MODES).optional(),
    dailyLimit: z.number().int().min(0).max(10000),
    lightAgent: member.optional(),
    localReport: z.boolean().optional(),
    tokenAlert: z.number().int().min(0).max(1_000_000_000).optional(),
  })
  .strict();
const metric = z.number().int().nonnegative().safe().optional();
// A broken subcounter must not remove the scope marker. Losing 'unknown'
// would silently turn an unverifiable cumulative count into per-turn usage.
const tokenMetric = metric.catch(undefined);
const tokenFlag = z.boolean().optional().catch(undefined);
const tokenDetails = z.object({
  scope: z.enum(['turn', 'request', 'delta', 'unknown']).catch('unknown'),
  input: tokenMetric, output: tokenMetric, cacheRead: tokenMetric, cacheWrite: tokenMetric, reasoning: tokenMetric,
  cacheInInput: tokenFlag, reasoningInOutput: tokenFlag,
}).optional().catch({ scope: 'unknown' });
const recordSchema = z.object({
  modelKey: z.string().regex(/^[a-f0-9]{64}$/).optional().catch(undefined),
  grantId: z.string().uuid().optional(),
  demandId: z.string().uuid().optional(),
  phase: z.enum(['development', 'repair', 'verification']).optional(),
  afterHubCheck: z.literal(true).optional(),
  continuation: z.enum(['native', 'history', 'fresh', 'steer']).optional(),
  tokenUsage: tokenDetails,
  contextChars: z.object({
    prompt: metric, system: metric, summary: metric, references: metric, instructions: metric, attachments: metric,
  }).optional().catch(undefined),
  agent: member,
  kind: z.enum(USAGE_KINDS),
  start: z.number().int().nonnegative(),
  result: z.enum(['started', 'ok', 'failed', 'cancelled']),
  duration: z.number().nonnegative().finite().optional(),
  tokens: z.number().int().nonnegative().safe().optional(),
  taskType: z.enum(TASK_TYPES).optional(),
  taskId: z.string().max(256).optional(),
  runId: z.string().max(128).optional(),
  retry: z.boolean().optional(),
  handoff: z.boolean().optional(),
});
export function usageFolder(dir: string) {
  return join(hubHome(), 'usage', projectKey(dir));
}
function dateKey(d: Date) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
const slot = /^[1-9]\d*\.json$/;
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
export function usageSettings(dir: string): UsageSettings {
  const file = join(usageFolder(dir), 'settings.json');
  try {
    return settingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (e) {
    if (missing(e)) return { ...DEFAULT_USAGE };
    throw new Error('无法读取项目预算，请在用量中心重新保存设置。');
  }
}
export function saveUsageSettings(dir: string, settings: UsageSettings) {
  atomicJson(join(usageFolder(dir), 'settings.json'), settingsSchema.parse(settings));
}
function slotCount(path: string) {
  try {
    return readdirSync(path).filter((n) => slot.test(n)).length;
  } catch (e) {
    if (missing(e)) return 0;
    throw e;
  }
}
export class BudgetExceeded extends Error {
  constructor(limit: number, left: number, scope: 'daily' | 'grant' = 'daily') {
    super(scope === 'grant'
      ? '本次委托的调用额度已用完（上限 ' + limit + ' 次），未派发额外请求。'
      : '本项目今日调用预算不足（上限 ' + limit + ' 次，剩余 ' + left + ' 次）。请在用量中心调整预算或明天再试。');
  }
}
// A preview needs today's occupied slots, not a month of call descriptions.
// Only reserve() can authorize an actual dispatch.
export function dailyBudget(dir: string) {
  const { dailyLimit } = usageSettings(dir);
  const remaining = dailyLimit ? Math.max(0, dailyLimit - slotCount(join(usageFolder(dir), dateKey(new Date())))) : undefined;
  return { dailyLimit, remaining };
}
export function checkBudget(dir: string, min = 1) {
  const { dailyLimit, remaining } = dailyBudget(dir);
  if (remaining !== undefined && remaining < min) throw new BudgetExceeded(dailyLimit, remaining);
}
// Exclusive creation reserves a slot before spawning the CLI, even across processes.
// A crash leaves the reservation visible and counted. No prompt, output or credentials on disk.
function reserve(dir: string, record: UsageRecord) {
  const path = join(usageFolder(dir), dateKey(new Date(record.start)));
  const { dailyLimit } = usageSettings(dir);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  // A rejected preflight can release an earlier slot while later calls are live.
  // Reuse the first hole, but count every occupied slot even if the limit fell.
  for (;;) {
    const occupied = new Set(readdirSync(path).filter((name) => slot.test(name)));
    if (dailyLimit && occupied.size >= dailyLimit) throw new BudgetExceeded(dailyLimit, 0);
    let i = 1;
    while (occupied.has(i + '.json')) i++;
    const file = join(path, i + '.json');
    try {
      writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      cache.delete(path);
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

function finishReservation(file: string, entry: UsageRecord, result: AgentRunResult | undefined, aborted: boolean) {
  // Only the adapter knows if inference was rejected before dispatch. Missing
  // metadata, exceptions and timeouts remain counted, even on cancellation.
  if (result && 'dispatched' in result && result.dispatched === false) {
    try {
      unlinkSync(file);
      cache.delete(dirname(file));
    } catch {
      console.warn('无法释放未派发请求的预算名额，请检查项目用量目录。');
    }
    return;
  }
  entry.duration = Math.max(0, result?.durationMs ?? Date.now() - entry.start);
  entry.result = aborted ? 'cancelled' : result?.ok ? 'ok' : 'failed';
  const tokens = result?.tokens;
  if (tokens !== undefined && Number.isSafeInteger(tokens) && tokens >= 0) entry.tokens = tokens;
  const details = tokenDetails.parse(result?.tokenUsage);
  if (details) entry.tokenUsage = details;
  // A failed telemetry write must never cause a completed command to run again.
  try {
    atomicJson(file, entry);
  } catch {
    console.warn('用量详情未能保存，本次调用已计入预算。');
  }
}

// A coordination grant is process-local and bound to one real work round.
// Steering can originate in a separate IPC callback, so we follow its exact
// meter tag instead of relying on the async context of the original request.
export interface TurnLimit {
  grantId?: string;
  beforeTurn?(): Promise<boolean | void>;
  onUsage?(tokens?: number): void;
  validate(): Promise<void>;
  reserve(acknowledged?: boolean): () => void; // refund only if dispatch definitely did not happen
}
const limits = new Map<string, { dir: string; agent: AgentId; limit: TurnLimit; activePhase?: UsageTag['phase'] }>();
export async function withTurnLimit<T>(
  dir: string, agent: AgentId, runId: string, limit: TurnLimit, work: () => Promise<T>,
): Promise<T> {
  if (!runId || limits.has(runId)) throw Error('该轮次已经绑定了调用授权。');
  limits.set(runId, { dir, agent, limit });
  try {
    return await work();
  } finally {
    limits.delete(runId);
  }
}

/** One reservation per actual model turn, including verification. Hub tool
 * results are local operations, never billable model requests on their own. */
export async function meterTurn<T extends AgentRunResult>(
  dir: string,
  key: AgentId,
  tag: UsageTag,
  signal: AbortSignal | undefined,
  send: () => Promise<T>,
  recheckAfterQueue?: () => Promise<void>,
): Promise<T> {
  signal?.throwIfAborted();
  requireConnection(key);
  const guard = tag.runId && tag.kind === 'task' ? limits.get(tag.runId) : undefined;
  const slot = tag.kind === 'consultation' ? undefined : workerSlot(key, signal);
  try {
    if (slot?.ready) {
      const identity = projectKey(dir);
      await slot.ready;
      assertProject(dir, identity);
      signal?.throwIfAborted();
      await recheckAfterQueue?.();
      signal?.throwIfAborted();
    }
    let acknowledged = false;
    if (guard) {
      if (guard.dir !== dir || guard.agent !== key) throw Error('委托项目或成员已经改变。');
      acknowledged = (await guard.limit.beforeTurn?.()) === true;
      signal?.throwIfAborted();
      await guard.limit.validate();
      signal?.throwIfAborted();
      if (limits.get(tag.runId!) !== guard) throw Error('委托轮次已结束。');
    }
    // A provider may have been disabled while we were queued or awaiting consent.
    requireConnection(key);
    if (!guard) return await dispatch(dir, key, tag, signal, send);
    // Both reservations are synchronous. Another ready task cannot spend
    // the last grant between validation, the daily slot and the call.
    const refund = guard.limit.reserve(acknowledged);
    // Steering comes from a separate IPC callback. Only the enclosing live
    // turn for this exact round may supply its phase, never a previous run.
    const steer = tag.continuation === 'steer';
    if (!steer) guard.activePhase = tag.phase;
    let started = false;
    let response: T | undefined;
    try {
      response = await dispatch(dir, key, {
        ...tag, phase: tag.phase ?? guard.activePhase, grantId: guard.limit.grantId,
      }, signal, () => {
        started = true;
        return send();
      });
      return response;
    } finally {
      if (!steer) delete guard.activePhase;
      if (!started || response?.dispatched === false) refund();
      else guard.limit.onUsage?.(response?.tokens);
    }
  } finally {
    slot?.release();
  }
}

const activeFiles = new Set<string>();
const usageListeners = new Set<(dir: string) => void>();
export function onUsageChanged(listener: (dir: string) => void) {
  usageListeners.add(listener);
  return () => { usageListeners.delete(listener); };
}
function changed(dir: string) {
  for (const listener of usageListeners) {
    try { listener(dir); } catch { /* The renderer may have closed. Never interrupt dispatch or accounting. */ }
  }
}

async function dispatch<T extends AgentRunResult>(
  dir: string, key: AgentId, tag: UsageTag, signal: AbortSignal | undefined, send: () => Promise<T>,
): Promise<T> {
  if (usageSettings(dir).mode === 'local-only' && !isLocalAgent(key))
    throw Error('仅本地模式已阻止云端调用，请选择本机模型或更改工作模式。');
  const entry: UsageRecord = recordSchema.parse({ ...tag, demandId: tag.demandId ?? demand.getStore()?.id, agent: key, start: Date.now(), result: 'started' });
  const file = reserve(dir, entry);
  activeFiles.add(file);
  changed(dir);
  let result: T | undefined;
  try {
    result = await send();
    return result;
  } finally {
    activeFiles.delete(file);
    finishReservation(file, entry, result, !!signal?.aborted);
    cache.delete(dirname(file));
    changed(dir);
  }
}

const original = new WeakMap<AgentAdapter, AgentAdapter>();
// An unpinned default can change outside Hub. Its historical usage remains
// visible but is not used for a prediction. Do not read provider credentials.
export function usageModelKeys(config: HubConfig) {
  const keys: Partial<Record<AgentId, string>> = {};
  for (const id of config.enabledAgents) {
    const { model, effort } = modelSettings(config.agents, id);
    if (model) keys[id] = createHash('sha256').update(JSON.stringify([id, model, effort])).digest('hex');
  }
  return keys;
}
export function meteredAdapters(dir: string, adapters: AdapterMap, config?: HubConfig): AdapterMap {
  const modelKeys = config && usageModelKeys(config);
  const identity = projectKey(dir);
  const wrapped: AdapterMap = {};
  for (const [key, input] of Object.entries(adapters)) {
    if (!input || !isAgentId(key)) continue;
    const base = original.get(input) ?? input;
    const adapter: AgentAdapter = {
      id: base.id,
      name: base.name,
      strengths: base.strengths,
      installCommand: base.installCommand,
      loginCommand: () => base.loginCommand(),
      detect: (opts) => providerPaused(key) ? Promise.resolve(pausedStatus(key)) : base.detect(opts),
      async run(prompt, opts) {
        opts.signal?.throwIfAborted();
        assertProject(dir, identity);
        if (opts.mode === 'worker' && !supportsRole(key, 'worker'))
          throw new Error('当前成员仅支持只读对话、规划和评审。');
        const tag = opts.usageTag ?? { kind: opts.isolatedMedia ? 'media' : opts.mode === 'worker' ? 'direct' : 'lead' };
        const contextChars = {
          ...tag.contextChars, prompt: prompt.length, system: opts.systemPrompt?.length, attachments: ((opts.images?.length ?? 0) + (opts.referenceFiles?.length ?? 0)) || undefined,
        };
        return meterTurn(dir, key, {
          ...tag, contextChars, modelKey: modelKeys?.[key], continuation: tag.continuation ?? (opts.resumeId ? 'native' : 'fresh'),
        }, opts.signal, () => base.run(prompt, opts), opts.recheckAfterQueue);
      },
    };
    original.set(adapter, base);
    wrapped[key] = adapter;
  }
  return wrapped;
}

// Completions use atomic rename. A directory timestamp covers both new reservations
// and completed writes, including writes from another Agent Hub process.
const cache = new Map<string, { stamp: number; records: UsageRecord[] }>();
async function readDay(day: string) {
  const stamp = (await stat(day)).mtimeMs;
  const saved = cache.get(day);
  if (saved?.stamp === stamp) return { records: saved.records, incomplete: false };
  const names = (await readdir(day)).filter((n) => slot.test(n));
  const records: UsageRecord[] = [];
  let incomplete = false;
  for (let i = 0; i < names.length; i += 32) {
    await Promise.all(
      names.slice(i, i + 32).map(async (name) => {
        try {
          const r = recordSchema.parse(JSON.parse(await readFile(join(day, name), 'utf8')));
          records.push(r.result === 'started' && activeFiles.has(join(day, name)) ? { ...r, inFlight: true } : r);
        } catch (e) {
          // A preflight may have released this reservation since readdir.
          if (!missing(e)) incomplete = true;
        }
      }),
    );
  }
  // A running or interrupted reservation must be rechecked on subsequent reads.
  if (!incomplete && !records.some((r) => r.result === 'started')) {
    if (cache.size >= 96) cache.delete(cache.keys().next().value!);
    cache.set(day, { stamp, records });
  } else cache.delete(day);
  return { records, incomplete };
}

async function recent(dir: string, from: Date, now: Date) {
  const root = usageFolder(dir);
  let days: string[];
  try {
    days = await readdir(root);
  } catch (e) {
    if (missing(e)) return { records: [], incomplete: false };
    throw e;
  }
  const records: UsageRecord[] = [];
  let incomplete = false;
  for (const key of days.filter((k) => /^\d{4}-\d\d-\d\d$/.test(k) && k >= dateKey(from) && k <= dateKey(now))) {
    try {
      const bucket = await readDay(join(root, key));
      if (bucket.incomplete) incomplete = true;
      for (const r of bucket.records) records.push(r);
    } catch {
      incomplete = true;
    }
  }
  records.sort((a, b) => a.start - b.start);
  return { records, incomplete };
}

// Attribute only reported calls tagged for this run. Do not prorate project-wide usage.
export async function runUsage(dir: string, runId: string, startedAt: string) {
  const start = new Date(startedAt);
  if (!Number.isFinite(start.getTime())) return;
  const now = new Date();
  if (start > now) return;
  const { records, incomplete } = await recent(dir, start, now);
  const totals = usageTotals(records.filter((row) => row.runId === runId));
  return { tokens: totals.tokens, partial: incomplete || totals.reported < totals.calls };
}

export async function usageReport(
  dir: string,
  period: UsagePeriod = 'today',
  others: string[] = [],
  includeSince?: number,
): Promise<UsageReport> {
  const now = new Date();
  const start = periodStart(period, now);
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  if (start < from.getTime()) from.setTime(start);
  // A restored demand can predate the dashboard window. Expand only the
  // underlying call history, never the selected period's project totals.
  if (includeSince != null && includeSince >= 0 && includeSince < from.getTime()) from.setTime(includeSince);
  const { records, incomplete } = await recent(dir, from, now);
  const projects = [{ path: dir, ...usageTotals(records.filter((r) => r.start >= start)) }];
  const visited = new Set([usageFolder(dir)]);
  let partial = incomplete;
  for (const path of new Set(others)) {
    try {
      const root = usageFolder(path);
      if (visited.has(root)) continue;
      visited.add(root);
      const rows = await recent(path, new Date(start), now);
      if (rows.incomplete) partial = true;
      if (rows.records.length) projects.push({ path, ...usageTotals(rows.records.filter((r) => r.start >= start)) });
    } catch (e) {
      if (!missing(e)) partial = true;
    }
  }
  const data = { records, projects, today: slotCount(join(usageFolder(dir), dateKey(now))), incomplete: partial };
  // The UI may repair damaged settings. Dispatch still reads usageSettings strictly.
  try {
    return { ...data, settings: usageSettings(dir) };
  } catch {
    return { ...data, settings: { ...DEFAULT_USAGE }, settingsInvalid: true };
  }
}
