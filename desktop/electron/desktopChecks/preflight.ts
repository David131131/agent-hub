import type { RepairSource } from '../../../src/core/desktopRepair.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { reviewRecord } from '../../../src/core/review.js';
import type { RepairPreflight, RepairRecord, ReplayAttempt } from '../../src/shared/repairs.js';
import { redact } from '../runtime/process.js';
import { inspectReplayEnvironment } from './distribution.js';

export const invalidSource = (): RepairPreflight => ({
  mode: 'stale',
  message: '无法确认验收时的版本。请在干净的 Git 项目或待审阅工作树中重新验收，也可以生成文字草稿。',
});

// The directory and installation fingerprint never come from the renderer.
export async function inspectEnvironment(dir: string, source: RepairSource, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const target = source.runId ? reviewRecord(source.runId).target : dir;
  const expected = source.runId ? source.candidateKey : source.key;
  if (projectKey(dir) !== source.key || projectKey(target) !== expected) throw Error(invalidSource().message);
  const { preflight, fingerprint } = await inspectReplayEnvironment(dir, target, source.head, signal);
  signal?.throwIfAborted();
  if (projectKey(dir) !== source.key || projectKey(target) !== expected) throw Error(invalidSource().message);
  // Project filenames and manifest data are untrusted. Keep only bounded display fields.
  const message = redact(preflight.message);
  const safe: RepairPreflight = {
    mode: preflight.mode,
    message,
    entry: preflight.entry && redact(preflight.entry),
    electronVersion: preflight.electronVersion && redact(preflight.electronVersion).slice(0, 80),
    dependencyCount: preflight.dependencyCount,
    issues: preflight.issues?.slice(0, 8).map(issue => redact(issue).slice(0, 240))
      .filter(issue => issue && issue !== message.slice(0, 240)),
  };
  return { preflight: safe, fingerprint };
}

export type ReplayProgress = Pick<ReplayAttempt, 'startedAt' | 'stage' | 'total'>;

export function replayErrorStage(error: unknown, fallback: ReplayAttempt['stage']): ReplayAttempt['stage'] {
  switch ((error as { code?: string } | null)?.code) {
    case 'dependency':
    case 'stale': return 'preflight';
    case 'window': return 'window';
    case 'launch': return 'launch';
    case 'cancelled': return 'cancelled';
    default: return fallback;
  }
}

export function rememberReplay(record: RepairRecord, progress: ReplayProgress) {
  const phase = record.phase;
  const attempt: ReplayAttempt = {
    ...progress,
    endedAt: Math.max(progress.startedAt, record.updatedAt),
    partial: !!record.partial,
    passed: record.after?.steps.filter(s => s.state === 'passed').length ?? 0,
    phase: phase === 'passed' || phase === 'failed' || phase === 'stopped' ? phase : 'incomplete',
    stage: phase === 'stopped' ? 'cancelled' : progress.stage,
    message: redact(record.message),
  };
  record.attempts = [...(record.attempts ?? []).slice(-5), attempt];
}
