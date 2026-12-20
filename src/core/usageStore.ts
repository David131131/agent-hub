import { isLocalAgent, supportsRole } from './registry.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AdapterMap, AgentAdapter } from './adapters/index.js';
import { atomicJson, hubHome } from './configFiles.js';
import { canonicalPath } from './windowsPaths.js';
import { isAgentId, TASK_TYPES, type AgentId, type AgentRunResult } from './types.js';
import {
  DEFAULT_USAGE,
  WORK_MODES,
  USAGE_KINDS,
  periodStart,
  usageTotals,
  type UsageSettings,
  type UsageRecord,
  type UsagePeriod,
  type UsageReport,
} from './usage.js';

const member = z.custom<AgentId>((v) => typeof v === 'string' && isAgentId(v));
export const settingsSchema = z
  .object({
    mode: z.enum(WORK_MODES),
    dailyLimit: z.number().int().min(0).max(10000),
    lightAgent: member.optional(),
  })
  .strict();
const recordSchema = z.object({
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
  const root = canonicalPath(dir);
  const key = createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex');
  return join(hubHome(), 'usage', key);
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
  constructor(limit: number, left: number) {
    super('本项目今日调用预算不足（上限 ' + limit + ' 次，剩余 ' + left + ' 次）。请在用量中心调整预算或明天再试。');
  }
}
export function checkBudget(dir: string, min = 1) {
  const { dailyLimit } = usageSettings(dir);
  if (!dailyLimit) return;
  const left = Math.max(0, dailyLimit - slotCount(join(usageFolder(dir), dateKey(new Date()))));
  if (left < min) throw new BudgetExceeded(dailyLimit, left);
}
// Exclusive creation reserves a slot before spawning the CLI, even across processes.
// A crash leaves the reservation visible and counted. No prompt, output or credentials on disk.
function reserve(dir: string, record: UsageRecord) {
  const path = join(usageFolder(dir), dateKey(new Date(record.start)));
  const { dailyLimit } = usageSettings(dir);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  for (let i = slotCount(path) + 1; !dailyLimit || i <= dailyLimit; i++) {
    const file = join(path, i + '.json');
    try {
      writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      cache.delete(path);
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new BudgetExceeded(dailyLimit, 0);
}

const original = new WeakMap<AgentAdapter, AgentAdapter>();
export function meteredAdapters(dir: string, adapters: AdapterMap): AdapterMap {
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
      detect: (opts) => base.detect(opts),
      async run(prompt, opts) {
        opts.signal?.throwIfAborted();
        // Recheck immediately before dispatch, including resumed jobs, summaries and quota handoffs.
        if (usageSettings(dir).mode === 'local-only' && !isLocalAgent(key))
          throw new Error('仅本地模式已阻止云端调用，请选择本机模型或更改工作模式。');
        if (opts.mode === 'worker' && !supportsRole(key, 'worker'))
          throw new Error('当前成员仅支持只读对话、规划和评审。');
        const entry: UsageRecord = recordSchema.parse({
          ...(opts.usageTag ?? { kind: opts.isolatedMedia ? 'media' : opts.mode === 'worker' ? 'direct' : 'lead' }),
          agent: key,
          start: Date.now(),
          result: 'started',
        });
        const file = reserve(dir, entry);
        let result: AgentRunResult | undefined;
        try {
          result = await base.run(prompt, opts);
          return result;
        } finally {
          entry.duration = Math.max(0, result?.durationMs ?? Date.now() - entry.start);
          entry.result = opts.signal?.aborted ? 'cancelled' : result?.ok ? 'ok' : 'failed';
          const tokens = result?.tokens;
          if (tokens !== undefined && Number.isSafeInteger(tokens) && tokens >= 0) entry.tokens = tokens;
          // A failed telemetry write must never cause a completed command to run again.
          try {
            atomicJson(file, entry);
          } catch {
            console.warn('用量详情未能保存，本次调用已计入预算。');
          }
        }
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
          records.push(r);
        } catch {
          incomplete = true;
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

export async function usageReport(
  dir: string,
  period: UsagePeriod = 'today',
  others: string[] = [],
): Promise<UsageReport> {
  const now = new Date();
  const start = periodStart(period, now);
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  if (start < from.getTime()) from.setTime(start);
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
