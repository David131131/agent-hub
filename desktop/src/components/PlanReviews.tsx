import { GitPullRequest } from 'lucide-react';
import { AGENT_META } from '../shared/routing';
import type { PlanReview } from '../shared/types';

const labels: Record<PlanReview['status'], string> = {
  applied: '已调整',
  unchanged: '无需调整',
  rejected: '建议未通过检查',
  unavailable: '未能复核',
  interrupted: '复核中断',
};

export function PlanReviews({ reviews }: { reviews?: PlanReview[] }) {
  if (!reviews?.length) return null;
  const changed = new Set(reviews.flatMap((r) => r.changes.map((c) => c.taskId)));
  return (
    <section className="rounded-xl border border-line bg-surface text-[12px] text-ink-secondary">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <GitPullRequest className="w-4 h-4 text-ink-muted" />
        <h3 className="font-semibold text-ink text-[13px]">动态计划调整</h3>
        <span className="ml-auto text-[11.5px] text-ink-muted">
          {reviews.length} 次复核记录 · {changed.size} 项任务已调整
        </span>
      </div>
      {reviews.map((r, i) => (
        <details key={i} open={r.status === 'applied'} className="border-t border-line px-4 py-2.5">
          <summary className="cursor-pointer text-[12px] leading-relaxed">
            第 {r.afterWave} 批后 · {AGENT_META[r.agent].shortName} · {labels[r.status]}
          </summary>
          <p className="mt-1.5 leading-relaxed break-words">{r.reason}</p>
          {r.changes.map((c) => (
            <div key={c.taskId} className="mt-2 rounded-lg bg-canvas border border-line p-2.5 space-y-1 break-words">
              <span className="text-ink font-mono text-[11px] font-medium">{c.taskId}</span>
              {!!c.addDependencies.length && <p>新增前置任务 · {c.addDependencies.join('、')}</p>}
              {c.note && <p className="leading-relaxed whitespace-pre-wrap">{c.note}</p>}
            </div>
          ))}
        </details>
      ))}
    </section>
  );
}
