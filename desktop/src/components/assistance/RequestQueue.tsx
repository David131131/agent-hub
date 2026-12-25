import { tr } from '../../i18n/index.js';
import { useLayoutEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, PencilLine } from 'lucide-react';
import { agentMeta } from '../../shared/routing';
import { labels, requestStatus, statusColor, type Card } from './displayState';
import type { Assistance } from './useAssistance';

export function RequestQueue({ ui, selected }: { ui: Assistance; selected: Card }) {
  const { cards, choose } = ui;
  const index = cards.indexOf(selected);
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected.id, cards.length]);
  if (cards.length < 2) return null;
  const step = (n: number) => choose(cards[(index + n + cards.length) % cards.length]);
  return (
    <nav aria-label={tr("协助请求列表")} className="flex gap-2 items-center border-b border-line px-3 py-2 text-xs">
      <div className="min-w-0 flex-1 flex gap-1 overflow-x-auto">
        {cards.map((c) => {
          const first = c.participants[0];
          const status = requestStatus(c);
          const name = first ? agentMeta(first.agent).shortName : tr("成员");
          return (
            <button
              type="button"
              key={c.id}
              ref={selected === c ? ref : undefined}
              aria-pressed={selected === c}
              title={name + ' · ' + status.label + '\n' + c.query.question}
              aria-label={name + ' · ' + labels[c.query.kind] + ' · ' + status.label + ' · ' + c.query.question}
              onClick={() => choose(c)}
              className={
                'flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 h-7 cursor-pointer ' +
                (selected === c ? 'bg-active text-ink font-medium' : 'text-ink-secondary hover:bg-hover')
              }
            >
              <span className="size-1.5 rounded-full" style={{ backgroundColor: statusColor(c) }} />
              <span className="max-w-44 truncate">
                {name}
                {c.participants.length > 1 ? tr(" 等") : ''} · {labels[c.query.kind]}
                {status.label !== tr("等待你处理") && ' · ' + status.label}
              </span>
              {ui.hasDraft(c) && <PencilLine size={12} aria-label={tr("有草稿")} />}
            </button>
          );
        })}
      </div>
      <div className="flex items-center text-ink-muted tabular-nums shrink-0">
        <button
          type="button"
          className="hover:bg-hover p-1.5 rounded-md cursor-pointer"
          aria-label={tr("上一项请求")}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={14} />
        </button>
        {index + 1} / {cards.length}
        <button
          type="button"
          className="hover:bg-hover p-1.5 rounded-md cursor-pointer"
          aria-label={tr("下一项请求")}
          onClick={() => step(1)}
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </nav>
  );
}
