import { tr } from '../i18n/index.js';
import { GitPullRequest } from 'lucide-react';
import { agentMeta } from '../shared/routing';
import type { PlanReview } from '../shared/types';

const labels: Record<PlanReview['status'], string> = {
  get applied() { return tr("已调整"); },
  get unchanged() { return tr("无需调整"); },
  get rejected() { return tr("建议未通过检查"); },
  get unavailable() { return tr("未能复核"); },
  get interrupted() { return tr("复核中断"); },
};

export function PlanReviews({ reviews }: { reviews?: PlanReview[] }) {
  if (!reviews?.length) return null;
  const changed = new Set(reviews.flatMap((r) => r.changes.map((c) => c.taskId)));
  return (
    <section className="rounded-xl border border-line bg-surface text-[12px] text-ink-secondary">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <GitPullRequest className="w-4 h-4 text-ink-muted" />
        <h3 className="font-semibold text-ink text-[13px]">{tr("动态计划调整")}</h3>
        <span className="ml-auto text-[11.5px] text-ink-muted">
          {reviews.length}{tr(" 次复核记录 · ")}{changed.size}{tr(" 项任务已调整")}
        </span>
      </div>
      {reviews.map((r, i) => (
        <details key={i} open={r.status === 'applied'} className="border-t border-line px-4 py-2.5">
          <summary className="cursor-pointer text-[12px] leading-relaxed">
            {tr("第 ")}{r.afterWave}{tr(" 批后 · ")}{agentMeta(r.agent).shortName} · {labels[r.status]}
          </summary>
          <p className="mt-1.5 leading-relaxed break-words">{r.reason}</p>
          {r.changes.map((c) => (
            <div key={c.taskId} className="mt-2 rounded-lg bg-canvas border border-line p-2.5 space-y-1 break-words">
              <span className="text-ink font-mono text-[11px] font-medium">{c.taskId}</span>
              {!!c.addDependencies.length && <p>{tr("新增前置任务 · ")}{c.addDependencies.join('、')}</p>}
              {c.note && <p className="leading-relaxed whitespace-pre-wrap">{c.note}</p>}
            </div>
          ))}
        </details>
      ))}
    </section>
  );
}
