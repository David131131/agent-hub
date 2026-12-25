import { tr, language } from '../../i18n/index.js';
import { CheckCircle2, CircleMinus } from 'lucide-react';
import { agentMeta } from '../../shared/routing';
import { labels, type HistoryEntry } from './displayState';

const outcomes = {
  get answered() { return tr("已回答"); },
  get skipped() { return tr("已跳过"); },
  get declined() { return tr("已拒绝"); },
  get dismissed() { return tr("已放弃恢复"); },
  get cancelled() { return tr("已取消"); },
};
export function AssistanceHistory({ entry }: { entry: HistoryEntry }) {
  const answered = entry.outcome === 'answered';
  const Icon = answered ? CheckCircle2 : CircleMinus;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
      }}
      className="group text-xs rounded-xl border border-line bg-surface [overflow-wrap:anywhere]"
    >
      <summary className="cursor-pointer flex items-center gap-2 px-3.5 py-2.5 text-ink-secondary">
        <Icon size={15} className={answered ? 'text-ok shrink-0' : 'text-ink-muted shrink-0'} />
        <span className="font-medium text-ink shrink-0">
          {labels[entry.kind]} · {outcomes[entry.outcome]}
        </span>
        <span className="truncate">
          {[...new Set(entry.participants.map((p) => agentMeta(p.agent).shortName))].join('、')}
        </span>
        <span className="ml-auto text-ink-muted shrink-0">
          {new Date(entry.resolvedAt).toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' })}
        </span>
        <span className="text-ink-muted group-open:rotate-90">›</span>
      </summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-4 pb-3 leading-relaxed whitespace-pre-wrap">
        <dt className="text-ink-muted">{tr("问题")}</dt>
        <dd>{entry.question}</dd>
        <dt className="text-ink-muted">{tr("你的决定")}</dt>
        <dd>{entry.decision}</dd>
        <dt className="text-ink-muted">{tr("处理结果")}</dt>
        <dd>{entry.result}</dd>
      </dl>
    </details>
  );
}
