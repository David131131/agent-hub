import { inspectRepairSource, makeRepairCandidate } from '../../../src/core/desktopRepair.js';
import { newRunId } from '../../../src/core/executor.js';
import * as G from '../../../src/core/git.js';
import { checkStatus, discoverChecks, verify } from '../../../src/core/verification.js';
import { combineTrees, verifyInputs, type CombinationInput } from '../../../src/core/workSessions/combination.js';
import type { WorkCombination } from '../../src/shared/workSessions.js';
import { redact } from '../runtime/process.js';
import type { ProjectSessions } from '../sessions.js';
import type { Binding } from './coordination.js';
import type { StoredWork, WorkBook } from './store.js';

export function prepareCombination(book: WorkBook, group: NonNullable<StoredWork['group']>) {
  const inputs: CombinationInput[] = group.ids.map((id, index) => {
    const row = book.entries.get(id);
    const runId = row?.session.candidateId;
    const head = row?.session.rounds.find((r) => r.id === runId)?.head;
    if (!row?.candidateKey || !head || !runId) throw Error('需要两份待审阅候选。');
    return { id, runId, head, key: row.candidateKey, title: group.tasks[index] };
  });
  const [a, b] = inputs;
  const combo: WorkCombination = {
    id: newRunId(),
    inputs: [a.runId, b.runId],
    heads: [a.head, b.head],
    phase: 'checking',
    message: '正在核对两份候选与项目基线',
    files: [],
    overlaps: [],
    checks: [],
  };
  return { combo, inputs };
}

export async function combine(
  projects: ProjectSessions,
  book: WorkBook,
  owner: StoredWork,
  cid: string,
  signal: AbortSignal,
  combo: WorkCombination,
  inputs: CombinationInput[],
  notify: () => void,
  binding?: Binding,
) {
  const { dir } = book;
  const { hub, approve, mode } = projects.repairContext(dir, cid);
  const group = owner.group!;
  const source = await inspectRepairSource(dir, undefined, group.id);
  const validate = async () => {
    signal.throwIfAborted();
    binding?.checkSource(source);
    await binding?.validate();
    if (
      group.combination !== combo ||
      owner.group !== group ||
      source.key !== book.projectKey ||
      inputs.some((i) => book.entries.get(i.id)?.session.candidateId !== i.runId)
    )
      throw Error('协作组已改变。');
    await verifyInputs(dir, inputs, book.projectKey, source.base, source.ref);
    signal.throwIfAborted();
  };
  await validate();
  const delivery = await makeRepairCandidate({
    dir,
    source,
    agent: owner.session.member.id,
    conversationId: cid,
    signal,
    runId: combo.id,
    session: {
      id: group.id,
      title: '协作组合 · ' + inputs.map((i) => book.entries.get(i.id)!.session.member.label).join(' + '),
      inputs,
      checkout: () => undefined,
      verify: async (target, head, files) => {
        await validate();
        combo.files = files;
        combo.message = '正在检查组合版本';
        notify();
        const settings = hub.config.verification;
        const checks = await verify({
          dir: target,
          original: dir,
          commands: discoverChecks(target, settings),
          settings,
          signal,
          baseline: [],
          fileChecks: binding?.fileChecks,
          candidateHead: head,
          batchChecks: mode !== 'ask',
          files,
          permissions: {
            mode: 'ask',
            approve: async (req, stop) => {
              combo.awaitingApproval = true;
              notify();
              try {
                if (!(await approve?.(req, stop))) return false;
                await validate();
                return true;
              } finally {
                delete combo.awaitingApproval;
                if (!signal.aborted) notify();
              }
            },
          },
          progress: (message) => {
            combo.message = redact(message).slice(0, 240);
            notify();
          },
        });
        await validate();
        if ((await G.headSha(target)) !== head || !(await G.isClean(target)))
          throw Error('检查改变了组合候选，请核对。');
        combo.checks = checks.map((c) => ({ ...c, detail: c.detail && redact(c.detail).slice(-3000) }));
        combo.verification = checkStatus(checks);
        return { checks: combo.checks, status: combo.verification };
      },
    },
    work: async (target) => {
      combo.message = '在独立目录组合两份候选';
      notify();
      await combineTrees(target, inputs, source.base, signal, (paths) => {
        combo.overlaps = paths;
        notify();
      });
    },
  });
  combo.head = delivery.head;
  combo.files = delivery.files;
  combo.canReview = true;
  combo.phase = combo.verification === 'failed' ? 'failed' : 'pending';
  combo.message =
    combo.phase === 'failed'
      ? '组合检查失败，不能采纳。请修正后重新组合。'
      : combo.verification === 'passed'
        ? '组合检查通过，请审阅后决定是否采纳。'
        : '组合已生成，尚未完整验证。请先核对效果。';
}
