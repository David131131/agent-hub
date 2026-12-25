import { tr } from '../i18n/index.js';
import { schedule } from '../../../src/core/scheduling';
import type { Forecast } from '../../../src/core/usage';
import type { AgentId, IsolationMode, Plan } from '../shared/types';
import { agentMeta } from '../shared/routing';

// Plans contain prose, not a manifest. Only show explicit relative file references.
function mentionedFiles(plan: Plan) {
  const files = new Set<string>();
  for (const task of plan.tasks) {
    for (const text of [task.title, task.instructions, task.acceptance]) {
      if (!text) continue;
      for (const token of text.split(/[\s，。、：；（）“”‘’"'`()[\],;]+/u)) {
        if (/^(?:\.\/)?(?:[\w.-]+\/)*[\w-]+\.[a-zA-Z][\w.-]*$/.test(token) &&
            !token.includes('..') && !/\.(com|org|net|cn|io)$/i.test(token)) {
          files.add(token.replace(/^\.\//, ''));
        }
      }
    }
  }
  return [...files];
}

function writeLocation(isolation?: IsolationMode, snapshotAvailable?: boolean) {
  if (isolation === 'worktree') return tr("先写入 Git 隔离副本，采纳后才更新原目录。");
  if (isolation === 'snapshot') return tr("先写入快照，采纳后才更新原目录。");
  if (snapshotAvailable) return tr("可选快照，采纳后写回。选原目录会直接修改文件，部分改动无法撤销。");
  if (isolation === 'in-place' || snapshotAvailable === false) return tr("直接写入原目录，部分改动无法撤销。");
  return tr("位置待确认，可能直接修改原目录，部分改动无法撤销。");
}

interface PlanSummaryProps {
  plan: Plan;
  preview: Map<string, { agent: AgentId; noneAvailable?: boolean }>;
  calls?: Forecast['calls'];
  isolation?: IsolationMode;
  snapshotAvailable?: boolean;
  fullAccess?: boolean;
}

export function PlanSummary({ plan, preview, calls, isolation, snapshotAvailable, fullAccess }: PlanSummaryProps) {
  const files = mentionedFiles(plan);
  const { collisions } = schedule(plan, true);
  const counts = new Map<AgentId, number>();
  let pending = 0;
  for (const assignment of preview.values()) {
    if (assignment.noneAvailable) pending++;
    else counts.set(assignment.agent, (counts.get(assignment.agent) ?? 0) + 1);
  }
  const workers = [...counts].map(([id, count]) => agentMeta(id).shortName + ' · ' + count + tr(" 项"));
  if (pending) workers.push(pending + tr(" 项待分配"));

  return (
    <dl className="mx-4 mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-xl bg-hover px-3 py-2.5 text-xs leading-relaxed text-ink-secondary">
      <dt className="text-ink-muted">{tr("执行成员")}</dt>
      <dd className="font-medium text-ink">{workers.join('，') || tr("待分配")}</dd>
      {calls && (
        <>
          <dt className="text-ink-muted">{tr("调用估计")}</dt>
          <dd>{tr("预计 ")}{calls[0] === calls[1] ? calls[0] : calls.join('–')}{tr(" 次调用，不含重试和修复。")}</dd>
        </>
      )}
      <dt className="text-ink-muted">{tr("影响文件")}</dt>
      <dd className="min-w-0">
        {files.length ? (
          <>
            {tr("计划提及 ")}<span className="font-mono">{files.slice(0, 3).join('、')}</span>
            {files.length > 3 && tr(" 等 ") + files.length + tr(" 个文件")}{tr("，实际改动待核对。")}
          </>
        ) : tr("未列出具体文件，实际改动待核对。")}
      </dd>
      {!!collisions.length && <>
        <dt className="text-ink-muted">{tr("错开写入")}</dt>
        <dd className="min-w-0 break-all">{tr("多个任务可能修改 ")}{collisions.slice(0, 3).join('、')}{collisions.length > 3 ? tr(" 等文件") : ''}{tr("，已分批执行。")}</dd>
      </>}
      <dt className="text-ink-muted">{tr("写入位置")}</dt>
      <dd>
        {writeLocation(isolation, snapshotAvailable)}
        {fullAccess && <p className="text-warn">{tr("完全访问已开启，成员还可直接修改原目录及项目外文件，可能无法审阅或撤销。")}</p>}
      </dd>
    </dl>
  );
}
