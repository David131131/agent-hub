import { inspectRepairSource } from '../../../src/core/desktopRepair.js';
import { reviewRecord } from '../../../src/core/review.js';
import { discoverChecks, verify } from '../../../src/core/verification.js';
import type { ProjectSessions } from '../sessions.js';
import type { StoredWork } from './store.js';
import { redactText } from '../runtime/process.js';

const stale = () => Error('原项目或待审阅版本已改变，请刷新后重新选择。');

// Reuse the verification copy and permission path. No adapter or native turn,
// no changes to the original delivery, and no renderer-supplied commands.
export async function checkAgain(
  projects: ProjectSessions, dir: string, row: StoredWork, runId: string, head: string,
  cid: string, signal: AbortSignal,
  progress: (stage: string) => void,
) {
  const { hub, mode, approve } = projects.repairContext(dir, cid);
  const validate = async () => {
    signal.throwIfAborted();
    const source = await inspectRepairSource(dir, runId, row.session.id);
    const current = projects.repairContext(dir, cid);
    if (current.hub !== hub || current.mode !== mode || row.session.candidateId !== runId ||
        source.key !== row.projectKey || source.head !== head || source.base !== row.base || source.ref !== row.ref ||
        !row.candidateKey || source.candidateKey !== row.candidateKey) throw stale();
    signal.throwIfAborted();
  };
  await validate();
  const { target } = reviewRecord(runId);
  const settings = hub.config.verification;
  if (!settings.enabled) throw Error('自动验收已关闭，请先在项目设置中开启。');
  const commands = discoverChecks(target, settings, { extendedTests: true });
  const checks = await verify({
    dir: target, original: dir, settings, files: row.session.rounds.at(-1)!.files,
    commands, signal, baseline: [], progress,
    permissions: {
      mode: 'ask',
      approve: async (request, abort) => {
        const ok = await approve?.({ ...request, title: '重新检查 ' + head.slice(0, 10) + ' · ' + request.title }, abort);
        await validate();
        return !!ok;
      },
    },
  });
  await validate();
  return {
    head, at: Date.now(),
    checks: checks.map(c => ({ ...c, detail: c.detail && redactText(c.detail).slice(-3000) })),
  };
}
