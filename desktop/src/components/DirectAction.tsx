import { tr } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Ellipsis, TriangleAlert } from 'lucide-react';

// Opening this menu never arms Enter in the composer. Its one-shot choice
// belongs to the exact draft and recipient that opened it.
export function DirectAction({
  text,
  disabled,
  run,
  recipient,
}: {
  text: string;
  disabled: boolean;
  run: (text: string) => Promise<void>;
  recipient: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    setOpen(false);
  }, [text, recipient, disabled]);
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', pointer);
    return () => document.removeEventListener('pointerdown', pointer);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative shrink-0"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        title={tr("更多发送方式")}
        aria-label={tr("更多发送方式")}
        aria-expanded={open}
        className="grid place-items-center h-8 w-8 rounded-lg text-ink-muted hover:bg-hover hover:text-ink cursor-pointer"
        disabled={disabled || running}
        onClick={() => setOpen((v) => !v)}
      >
        <Ellipsis size={17} />
      </button>
      {open && (
        <div className="absolute bottom-10 right-0 z-30 w-64 rounded-xl border border-line bg-surface shadow-lg p-3 space-y-2 text-xs">
          <p className="flex gap-1.5 items-center font-medium">
            <TriangleAlert size={14} className="text-warn" />
            {tr("直接执行 · ")}{recipient}
          </p>
          <p id="direct-notice" className="leading-relaxed text-ink-secondary">
            {tr("本次会直接修改原项目，跳过计划与审阅，无法一键撤销。")}
          </p>
          <button
            type="button"
            disabled={disabled || !text.trim() || running}
            aria-describedby="direct-notice"
            className="bg-warn-soft text-warn w-full rounded-lg py-2 font-medium cursor-pointer disabled:opacity-50"
            onClick={async () => {
              if (pending.current || disabled || !text.trim()) return;
              pending.current = true;
              setRunning(true);
              setOpen(false);
              try {
                await run(text.trim());
              } finally {
                pending.current = false;
                setRunning(false);
              }
            }}
          >
            {tr("确认直接执行这一次")}
          </button>
        </div>
      )}
    </div>
  );
}
