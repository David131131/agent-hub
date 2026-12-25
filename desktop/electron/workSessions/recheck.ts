import { createHash } from 'node:crypto';
import { inspectRepairSource, makeRepairCandidate } from '../../../src/core/desktopRepair.js';
import { newRunId } from '../../../src/core/executor.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { reviewRecord } from '../../../src/core/review.js';
import { discoverChecks, verify, type CheckCommand, type CheckProgress } from '../../../src/core/verification.js';
import type { WorkRound } from '../../src/shared/workSessions.js';
import { compareRecheck } from '../../src/shared/recheckComparison.js';
import type { ProjectSessions } from '../sessions.js';
import type { StoredWork } from './store.js';
import { redactText } from '../runtime/process.js';

const stale = () => Error('原项目或待审阅版本已改变，请刷新后重新选择。');

// Labels are not evidence of the same arguments or timeout. Never accept a key from the renderer.
export function checkPlanKey(head: string, files: string[], commands: CheckCommand[], seconds: number) {
  const plan = commands.map(c => [c.name, c.argv, c.smokeEntry]);
  return createHash('sha256').update(JSON.stringify([1, head, files, plan, seconds])).digest('hex');
}

export async function pinCandidate(dir: string, row: StoredWork, runId: string, head: string) {
  const source = await inspectRepairSource(dir, runId, row.session.id);
  if (row.session.candidateId !== runId || source.key !== row.projectKey || source.head !== head ||
      source.base !== row.base || source.ref !== row.ref || !row.candidateKey ||
      source.candidateKey !== row.candidateKey) throw stale();
  return source;
}

// Ordinary rechecks are informational. Only a separate, explicit action can create a
// new pending report. Neither flow edits the old report or calls a model.
export async function checkAgain(
  projects: ProjectSessions, dir: string, row: StoredWork, initial: WorkRound, head: string,
  cid: string, signal: AbortSignal, progress: (stage: string) => void, exact: boolean, onProgress?: (value?: CheckProgress) => void,
) {
  const runId = initial.id;
  const { hub, mode, approve } = projects.repairContext(dir, cid);
  const validate = async () => {
    signal.throwIfAborted();
    const source = await pinCandidate(dir, row, runId, head);
    const current = projects.repairContext(dir, cid);
    if (current.hub !== hub || current.mode !== mode) throw stale();
    signal.throwIfAborted();
    return source;
  };
  const started = Date.now();
  const source = await validate();
  const { target, d } = reviewRecord(runId);
  const settings = hub.config.verification;
  if (!settings.enabled) throw Error('自动验收已关闭，请先在项目设置中开启。');
  const commands = discoverChecks(target, settings, { extendedTests: !exact });
  // A later round can include previous changes. Verify the entire delivery again.
  const { files, checks: first } = d.verification;
  const assertPlan = (folder: string, scope: string[]) => {
    const config = hub.config.verification;
    if (initial.verification !== 'failed' || d.verification.status !== 'failed' ||
        !first.some(c => c.state === 'failed') || !commands.length || !config.enabled ||
        !compareRecheck(first, initial.checks).samePlan ||
        initial.checkPlan !== checkPlanKey(head, scope, discoverChecks(folder, config), config.timeoutSeconds))
      throw Error('缺少原始检查依据，或检查命令、时限、文件范围有变化。可以重新检查候选，但不能生成新的审阅记录。');
  };
  if (exact) assertPlan(target, files);
  const checks = await verify({
    dir: target, original: dir, settings, files, commands, signal, baseline: [], progress, onProgress,
    permissions: {
      mode: 'ask',
      approve: async (request, abort) => {
        const label = exact ? '按原计划重新验收 · 全部通过后新建待审阅记录 ' : '重新检查 ';
        const ok = await approve?.({ ...request, title: label + head.slice(0, 10) + ' · ' + request.title }, abort);
        await validate();
        if (exact) assertPlan(target, files);
        return !!ok;
      },
    },
  });
  await validate();
  const result = {
    head, at: Date.now(),
    checks: checks.map(c => ({ ...c, detail: c.detail && redactText(c.detail).slice(-3000) })),
  };
  const compared = compareRecheck(first, checks);
  if (!exact || !compared.samePlan || !compared.allPassed) return { result };
  assertPlan(target, files);
  progress('建立新的待审阅记录');
  const title = '按原检查计划重新验收';
  const next = await makeRepairCandidate({
    dir, source, agent: row.session.member.id, conversationId: cid, signal, runId: newRunId(),
    work: async () => { throw stale(); },
    session: {
      id: row.session.id, title, revalidateOf: runId,
      checkout: () => row.checkout && { runId: row.checkout.runId, key: row.checkout.key },
      verify: async (folder, revision, scope) => {
        await validate();
        if (revision !== head) throw stale();
        assertPlan(folder, scope);
        return { checks: result.checks, status: 'passed' };
      },
    },
  });
  const round: WorkRound = {
    id: next.runId, taskId: 'work', prompt: title, phase: 'pending', revalidatedFrom: runId,
    started, ended: Date.now(), from: head, head, files: next.files, activity: [title], calls: 0,
    verification: 'passed', checks: result.checks, checkPlan: initial.checkPlan,
    message: '同一版本已按原计划通过检查。未调用模型，尚未采纳，请审阅改动。',
  };
  return { result, round, candidateKey: projectKey(reviewRecord(next.runId).target) };
}
