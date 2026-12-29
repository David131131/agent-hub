import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { hubHome } from '../configFiles.js';
import { inspectRepairSource } from '../desktopRepair.js';
import * as G from '../git.js';
import { runCommand } from '../exec.js';
import { missingContributions } from '../mergeEvidence.js';
import { objectId, reviewRecord, type ReviewRecord } from '../review.js';

const input = z.object({
  id: z.string().uuid(),
  runId: z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/),
  head: z.string().regex(objectId),
  key: z.string().regex(/^[0-9a-f]{64}$/),
  title: z.string().max(2000),
});
export type CombinationInput = z.infer<typeof input>;
const stale = () => Error('组合依据已经改变，请回到协作组重新核对两份候选。');
export async function verifyInputs(
  dir: string,
  inputs: CombinationInput[],
  identity: string,
  base: string,
  ref: string,
) {
  for (const item of inputs) {
    const source = await inspectRepairSource(dir, item.runId, item.id);
    if (
      source.key !== identity ||
      source.head !== item.head ||
      source.candidateKey !== item.key ||
      source.base !== base ||
      source.ref !== ref
    )
      throw stale();
  }
}

// Both single-member and combined decisions can arrive from history or the CLI,
// without an open desktop workspace. Read the same bounded, project-scoped file.
function readMember(identity: string, id: string) {
  const folder = join(hubHome(), 'workspaces', identity + '.work-sessions');
  if (!z.string().uuid().safeParse(id).success || !lstatSync(folder).isDirectory()) throw stale();
  const file = join(folder, id + '.json');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024) throw stale();
  const row = JSON.parse(readFileSync(file, 'utf8'));
  if (row.projectKey !== identity || row.session?.id !== id) throw stale();
  return row;
}

// Historical copies remain readable and individually discardable. A successful
// newer delivery supersedes the previous approval even if it has the same SHA.
export function assertLatestWorkCandidate(record: ReviewRecord, owner: string, candidateKey: string) {
  const changed = () => Error('工作会话已更新或无法核对，请回到原会话查看最新候选。旧版仍可对照或单独丢弃。');
  let row;
  try {
    row = readMember(record.identity, owner);
  } catch {
    throw changed();
  }
  const { session } = row;
  const { run, range } = record;
  if (!Array.isArray(session.rounds) || row.base !== range.base || row.ref !== run.ref ||
      session.member?.id !== run.results[0]?.agent) throw changed();
  const last = session.rounds.at(-1);
  if (last && !last.ended && ['confirming', 'running', 'waiting', 'checking', 'stopping'].includes(last.phase)) {
    // WorkBook can recover a durable result after interruption before it has
    // saved the updated session. Only that exact final receipt may qualify.
    if (last.id !== run.runId || (last.head && last.head !== range.head)) throw changed();
    return;
  }
  const current = session.rounds.findLast((r: { head?: string }) => !!r?.head);
  if (session.candidateId !== run.runId || row.candidateKey !== candidateKey ||
      current?.id !== run.runId || current.head !== range.head || !current.ended || current.phase !== 'pending' ||
      (current.verification && current.verification !== record.d.verification.status))
    throw changed();
}

// Revalidation creates a second review of the same commit. Only the newest
// receipt can release the native checkout, even when an old report is discarded.
export function ownsWorkCheckout(record: ReviewRecord, owner: string, checkout: { runId: string; key: string }) {
  const row = readMember(record.identity, owner);
  const last = row.session.rounds?.at(-1);
  return row.session.candidateId === record.run.runId && last?.id === record.run.runId && !!last.ended &&
    row.checkout?.runId === checkout.runId && row.checkout.key === checkout.key && row.checkout.head === record.range.head;
}

// Review may be invoked via history or after a restart. A newer combination,
// a disbanded pair or a newer member version invalidates earlier approvals.
export async function validateCombination(record: ReviewRecord, groupId: string, raw: unknown) {
  const inputs = z.tuple([input, input]).parse(raw);
  if (!record.identity || inputs[0].id === inputs[1].id || inputs[0].runId === inputs[1].runId) throw stale();
  function latest() {
    for (const [index, item] of inputs.entries()) {
      const row = readMember(record.identity, item.id);
      if (
        row.session.candidateId !== item.runId ||
        row.candidateKey !== item.key ||
        !row.session.rounds?.at(-1)?.ended
      )
        throw stale();
      if (index === 0) {
        const group = row.group,
          combo = group?.combination;
        if (
          group?.id !== groupId ||
          combo?.id !== record.run.runId ||
          combo?.head !== record.range.head ||
          combo?.stale ||
          combo.phase !== 'pending' ||
          inputs.some((i, n) => group.ids[n] !== i.id || combo.inputs[n] !== i.runId || combo.heads[n] !== i.head)
        )
          throw stale();
      }
    }
  }
  latest();
  await verifyInputs(record.cwd, inputs, record.identity, record.range.base, record.run.ref!);
  for (const i of inputs) if (!(await G.isAncestor(record.repo, i.head, record.range.head))) throw stale();
  latest();
}

// Inputs are pinned commits. No model, checkout of a member branch or conflict
// resolver participates. A clean Git merge alone is not proof of both changes.
export async function combineTrees(
  dir: string,
  inputs: CombinationInput[],
  base: string,
  signal: AbortSignal,
  overlap: (paths: string[]) => void,
) {
  const [left, right] = inputs;
  const common = await runCommand('git', ['merge-base', left.head, right.head], { cwd: dir, timeoutMs: 20000 });
  const fork = common.stdout.trim();
  if (common.exitCode !== 0 || !objectId.test(fork) || !(await G.isAncestor(dir, base, fork))) throw stale();
  const [a, b] = await Promise.all(inputs.map((i) => G.changedFiles(dir, fork, i.head)));
  const shared = a.filter((path) => b.includes(path));
  overlap(shared);
  for (const i of inputs) {
    signal.throwIfAborted();
    const result = await G.merge(dir, i.head, 'agent-hub: combine ' + i.runId);
    if (!result.ok) {
      if (result.conflicts.length) {
        overlap([...new Set([...shared, ...result.conflicts])]);
        await G.abortMerge(dir);
      }
      throw Error('候选合并冲突或 Git 拒绝合并。请在成员会话中处理后重新组合。');
    }
  }
  signal.throwIfAborted();
  const head = await G.headSha(dir);
  if (!head || !(await G.isClean(dir))) throw stale();
  for (const i of inputs) if (!(await G.isAncestor(dir, i.head, head))) throw stale();
  const final = new Set(await G.changedFiles(dir, base, head));
  for (const i of inputs) {
    const changed = await G.changedFiles(dir, base, i.head);
    if (changed.some((path) => !final.has(path))) throw Error('组合后有成员改动消失，请手动核对两份候选。');
  }
  const task = (i: CombinationInput, filesChanged: string[]) => {
    const result = reviewRecord(i.runId).run.results[0];
    return {
      ...result,
      task: { ...result.task, id: i.id },
      filesChanged,
      mergedRange: { base: fork, head: i.head },
      branch: i.head,
    };
  };
  const missing = await missingContributions(
    dir,
    task(right, b),
    { base: left.head, head },
    [task(left, a)],
    shared.length > 0,
  );
  if (missing.size) throw Error('重叠文件无法确认保留双方改动，请先核对差异再组合。');
}
