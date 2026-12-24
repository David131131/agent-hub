import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { agentIdSchema } from '../../../src/core/agentSchema.js';
import { atomicJson, hubHome } from '../../../src/core/configFiles.js';
import type { RepairSource } from '../../../src/core/desktopRepair.js';
import type { DesktopCheck } from '../../src/shared/desktopChecks.js';
import type { RepairRecord } from '../../src/shared/repairs.js';
import { redact } from '../runtime/process.js';
import { desktopPlan } from './schema.js';

const runId = z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/);
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const n = z.number().int().nonnegative().safe();
const sourceSchema = z
  .object({
    key: sha,
    ref: z.string().min(1).max(1024),
    base: sha,
    head: sha,
    runId: runId.optional(),
    candidateKey: sha.optional(),
  })
  .strict();
const step = z
  .object({
    action: z.enum(['window', 'tab', 'expand', 'scroll', 'search', 'assert']),
    expected: z.string().max(80).optional(),
    target: z.string().max(48).optional(),
    state: z.enum(['passed', 'failed', 'attention', 'running', 'skipped', 'pending']),
    elapsedMs: n.optional(),
    actual: z.string().max(600).optional(),
  })
  .strict();
const check = z
  .object({
    id: z.string().uuid(),
    dir: z.string().max(8192),
    runId: runId.optional(),
    phase: z.enum(['confirming', 'running', 'paused', 'manual', 'passed', 'failed', 'incomplete', 'stopped']),
    message: z.string().max(600),
    startedAt: n,
    endedAt: n.optional(),
    steps: z
      .array(step)
      .min(1)
      .max(8)
      .refine(
        (rows) =>
          desktopPlan.safeParse(rows.map(({ action, target, expected }) => ({ action, target, expected }))).success,
      ),
    capture: z.literal(false),
    runtimeId: z.literal(''),
  })
  .strict();
const preflight = z.object({
  mode: z.enum(['automatic', 'manual', 'stale']),
  message: z.string().max(600),
  entry: z.string().max(600).optional(),
  electronVersion: z.string().max(80).optional(),
  dependencyCount: n.optional(),
  issues: z.array(z.string().max(240)).max(8).optional(),
}).strict();
const attempt = z.object({
  startedAt: n,
  endedAt: n,
  phase: z.enum(['passed', 'failed', 'stopped', 'incomplete']),
  stage: z.enum(['preflight', 'launch', 'window', 'check', 'cancelled']),
  partial: z.boolean(),
  passed: n.max(8),
  total: n.min(1).max(8),
  message: z.string().max(600),
}).strict().refine(a => a.passed <= a.total && a.endedAt >= a.startedAt &&
  (a.phase !== 'passed' || (a.stage === 'check' && a.passed === a.total)));
const recordSchema = z
  .object({
    manualOnly: z.boolean().optional(),
    preflight: preflight.optional(),
    attempts: z.array(attempt).max(6).optional(),
    id: runId,
    dir: z.string().max(8192),
    conversationId: z.string().min(1).max(256),
    phase: z.enum([
      'confirming',
      'repairing',
      'ready',
      'launching',
      'checking',
      'passed',
      'failed',
      'stopped',
      'incomplete',
    ]),
    message: z.string().max(600),
    startedAt: n,
    updatedAt: n,
    agent: agentIdSchema,
    selected: z.array(n.max(7)).min(1).max(8),
    sourceHead: sha,
    before: check,
    after: check.optional(),
    candidateId: runId.optional(),
    head: sha.optional(),
    files: z.array(z.string().max(4096)).max(300),
    calls: n.optional(),
    tokens: n.optional(),
    partial: z.boolean().optional(),
    canReview: z.boolean(),
    canReplay: z.boolean(),
  })
  .strict();
const persisted = z
  .object({ source: sourceSchema, record: recordSchema })
  .strict()
  .refine(
    ({ source, record: r }) =>
      r.before.phase === 'failed' &&
      r.before.dir === r.dir &&
      source.head === r.sourceHead &&
      source.runId === r.before.runId &&
      r.selected.every((i) => r.before.steps[i]?.state === 'failed') &&
      new Set(r.selected).size === r.selected.length &&
      (!r.attempts || (!!r.candidateId && r.attempts.every(a =>
        a.total === (a.partial ? Math.max(...r.selected) + 1 : r.before.steps.length) &&
        a.partial === (a.total < r.before.steps.length)))) &&
      (!r.after || (r.after.runId === r.id && r.after.dir === r.dir)) &&
      (r.candidateId === undefined ? !r.head : r.candidateId === r.id && !!r.head),
  );

export type StoredRepair = { source: RepairSource; record: RepairRecord };
export function summary(r: DesktopCheck): DesktopCheck {
  // Construct a new object: no private channel ID, image handles, input, or permission.
  return {
    id: r.id,
    dir: r.dir,
    runId: r.runId,
    phase: r.phase,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    capture: false,
    runtimeId: '',
    message: redact(r.message),
    steps: r.steps.map(({ action, target, expected, state, elapsedMs, actual }) => ({
      action,
      target,
      expected,
      state,
      elapsedMs,
      actual: actual && redact(actual),
    })),
  };
}

export const inFlight = (r: RepairRecord) => ['confirming', 'repairing', 'launching', 'checking'].includes(r.phase);
export class RepairStore {
  private cache = new Map<string, Map<string, StoredRepair>>();
  private revisions = new Map<string, string>();
  private revision(file: string) {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return 'new';
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8388608n)
      throw Error('本机修复记录文件异常，请先检查本机存储。');
    return [stat.dev, stat.ino, stat.ctimeNs, stat.size].join('-');
  }
  private file(key: string) {
    const file = join(hubHome(), 'desktop-repairs', sha.parse(key) + '.json');
    const folder = lstatSync(dirname(file), { throwIfNoEntry: false });
    if (folder && !folder.isDirectory()) throw Error('修复记录目录已改变。');
    return file;
  }
  rows(key: string) {
    const file = this.file(key);
    const revision = this.revision(file);
    const existing = this.cache.get(key);
    if (existing) {
      if (this.revisions.get(key) !== revision) throw Error('修复记录已被外部修改，请重启应用核对。');
      return existing;
    }
    const rows = new Map<string, StoredRepair>();
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024) throw Error();
      const items = z
        .array(persisted)
        .max(100)
        .parse(JSON.parse(readFileSync(file, 'utf8')));
      for (const item of items) {
        const r = item.record;
        if (item.source.key !== key || rows.has(r.id)) throw Error();
        if (inFlight(r)) {
          r.phase = 'incomplete';
          r.message = '上次验收或修复中断。没有自动重试，请检查项目后继续。';
          if (r.after && !r.after.endedAt) {
            r.after.phase = 'incomplete';
            for (const step of r.after.steps) if (['running', 'pending'].includes(step.state)) step.state = 'attention';
          }
        }
        r.canReplay = !!r.candidateId;
        r.canReview = !!r.candidateId;
        rows.set(r.id, item);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw Error('本机修复记录异常，原文件已保留。请先检查本机存储。');
    }
    this.revisions.set(key, revision);
    this.cache.set(key, rows);
    return rows;
  }
  private save(key: string, items: StoredRepair[]) {
    if (items.length > 100 || Buffer.byteLength(JSON.stringify(items, null, 2)) > 8 * 1024 * 1024 - 1)
      throw Error('修复记录已满，请先清理不再需要的记录。');
    const file = this.file(key);
    if (this.revisions.get(key) !== this.revision(file)) throw Error('修复记录已经变化，已停止写入。');
    atomicJson(file, items);
    this.revisions.set(key, this.revision(file));
  }
  put(item: StoredRepair) {
    const { key } = item.source,
      rows = this.rows(key);
    const checked = persisted.safeParse(item);
    if (!checked.success) throw Error('无法核验修复记录，请查看本次运行详情。');
    const next = new Map(rows);
    next.set(item.record.id, item);
    this.save(key, [...next.values()]);
    rows.set(item.record.id, item);
  }
  remove(key: string, id: string) {
    const rows = this.rows(key);
    this.save(
      key,
      [...rows.values()].filter((item) => item.record.id !== id),
    );
    rows.delete(id);
  }
}
