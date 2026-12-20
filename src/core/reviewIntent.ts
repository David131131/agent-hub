import { assertProject } from './projectIdentity.js';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicJson } from './configFiles.js';
import * as G from './git.js';
import type { ReviewRecord, ReviewAction } from './review.js';
import { snapshotFingerprint } from './snapshotRun.js';
import { prepareSnapshotPoint, releaseSnapshotFiles, snapshotState, type SnapshotPoint } from './snapshotUndo.js';

type Intent = {
  operation: 'accept' | 'undo';
  version: string;
  snapshot?: SnapshotPoint;
  revert?: string;
};

export type ReviewRecovery = { reason: string; actions: ReviewAction[] };
const key = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const version = ({ run, range }: ReviewRecord) => key([run.runId, run.reviewRoot, run.ref, range.mode, range.base, range.head]);
const intentName = 'review-intent.json';
const file = ({ run }: ReviewRecord) => join(run.logDir, intentName);
const uncertain = () => new Error('无法核对上一次操作，项目可能已更新。已保留候选和恢复文件，请检查项目。');

export function hasReviewIntent(logDir: string) {
  // A lost or unreadable sidecar must not authorize discarding orphaned preimages.
  return readdirSync(logDir).some(name => name === intentName || /^snapshot-[a-zA-Z0-9]{6}$/.test(name));
}

function readIntent(record: ReviewRecord): Intent | undefined {
  const path = file(record);
  let saved: { intent: Intent; digest: string };
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat && !record.run.snapshotBackupKey && !hasReviewIntent(record.run.logDir)) return;
    if (!stat) throw uncertain();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024) throw uncertain();
    saved = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw uncertain();
  }
  if (!saved?.intent) throw uncertain();
  const { intent, digest } = saved;
  if (
    digest !== key(intent) ||
    intent.version !== version(record) ||
    !['accept', 'undo'].includes(intent.operation) ||
    (record.run.mode === 'snapshot') !== !!intent.snapshot ||
    (record.run.snapshotBackupKey && key(intent.snapshot) !== record.run.snapshotBackupKey) ||
    (intent.snapshot && key(intent.snapshot.files.map(f => f.name).sort()) !== key([...record.d.verification.files].sort()))
  ) throw uncertain();
  return intent;
}

async function diskState(record: ReviewRecord, intent: Intent) {
  const { cwd, run, range } = record;
  if (intent.snapshot) {
    const state = await snapshotState(record, intent.snapshot);
    return intent.operation === 'undo' ? (state.before ? 'reverted' : 'applied') : (state.after ? 'applied' : 'original');
  }
  const head = await G.headSha(cwd);
  if ((await G.branchRef(cwd)) !== run.ref || !(await G.isClean(cwd))) throw uncertain();
  if (intent.operation === 'undo') {
    if (!intent.revert || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(intent.revert) ||
      !(await G.isUndo(cwd, range.base, range.head, intent.revert))) throw uncertain();
    if (head === intent.revert) return 'reverted';
  } else if (head === range.base) return 'original';
  if (head === range.head) return 'applied';
  throw uncertain();
}

// The presence of the journal alone doesn't mean a write failed. result.json may
// already have committed the decision, with the preimages still needed for undo.
export async function inspectIntent(record: ReviewRecord) {
  const { d } = record;
  const intent = readIntent(record);
  if (!intent || ['discarded', 'reverted'].includes(d.outcome) || (d.published && intent.operation === 'accept'))
    return { intent, recovery: undefined };
  const state = await diskState(record, intent);
  let recovery: ReviewRecovery;
  if (intent.operation === 'undo') {
    recovery = {
      reason: state === 'reverted' ? '已恢复原文件，请确认并补记撤销结果。' : '撤销尚未完成，请核对项目后继续撤销。',
      actions: ['undo'],
    };
  } else if (state === 'applied') {
    recovery = { reason: '项目已写入，采纳结果尚未保存。可补记采纳或撤销。', actions: ['accept', 'undo'] };
  } else {
    recovery = { reason: '采纳已中断，已核对原项目未写入。可重试或丢弃候选版本。', actions: ['accept', 'discard'] };
  }
  return { intent, recovery, state };
}

export async function applyDecision(
  record: ReviewRecord,
  action: 'accept' | 'undo',
  inspection: Awaited<ReturnType<typeof inspectIntent>>,
) {
  const { cwd, run, range } = record;
  const undo = action === 'undo';
  const recorded = inspection.intent;
  const written = inspection.state === (undo ? 'reverted' : 'applied');
  const intent: Intent = { operation: action, version: version(record) };
  if (run.mode === 'snapshot') {
    if (undo && !recorded?.snapshot) throw new Error('旧版快照缺少原始字节和权限，无法保证完整撤销。已保留快照，请手动核对。');
    intent.snapshot = recorded?.snapshot ?? await prepareSnapshotPoint(record);
    if (undo && !written && !(await snapshotState(record, intent.snapshot)).after) throw uncertain();
  } else {
    if (!written) await G.assertPublishable(cwd, undo ? range.head : range.base, run.ref!);
    if (undo) intent.revert = recorded?.revert ?? await G.prepareUndo(cwd, range.base, range.head, run.runId);
  }
  if (!written) {
    try {
      atomicJson(file(record), { intent, digest: key(intent) });
    } catch (error) {
      if (intent.snapshot && !recorded) await releaseSnapshotFiles(record, intent.snapshot, false).catch(() => {});
      throw error;
    }
    if (intent.snapshot) {
      if (!undo && !recorded && (await snapshotFingerprint(cwd)) !== run.snapshotFingerprint)
        throw new Error('原项目已改变（文件、分支或暂存区），已停止回写。');
      const state = await snapshotState(record, intent.snapshot);
      if (undo ? !state.after : !state.before) throw uncertain();
      assertProject(cwd, record.identity);
      await state.write(undo ? 'before' : 'after');
    } else {
      assertProject(cwd, record.identity);
      await G.publish(cwd, undo ? range.head : range.base, run.ref!, undo ? intent.revert! : range.head);
    }
    if (await diskState(record, intent) !== (undo ? 'reverted' : 'applied')) throw uncertain();
  }
  if (intent.snapshot) {
    if (undo) delete run.snapshotBackupKey;
    else {
      run.snapshotBackupKey = key(intent.snapshot);
      run.snapshotFingerprint = await snapshotFingerprint(cwd).catch(() => undefined);
    }
  } else {
    run.publishedSha = range.head;
    if (undo) run.revertedSha = intent.revert;
  }
  return intent;
}

/** Called only after the durable result replaces the old one. */
export async function finishDecision(record: ReviewRecord, intent?: Intent) {
  if (!intent) return;
  if (intent.snapshot) {
    await releaseSnapshotFiles(record, intent.snapshot, record.d.published);
    if (record.d.published) return;
  }
  await unlink(file(record));
}
