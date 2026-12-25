import { tr } from '../../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../ui/Button';

export const field = 'w-full min-w-0 rounded-lg border border-line bg-canvas px-2.5 py-2 text-ink text-[13px] leading-relaxed focus:border-line-strong';
export const section = 'bg-surface rounded-xl border border-line p-3 space-y-2';
export const hint = 'text-xs leading-relaxed text-ink-secondary [overflow-wrap:anywhere]';

export function GroupSurface({ title, children, close, footer, error, dock }: {
  title: string; children: ReactNode; close: () => void; footer?: ReactNode; error?: string; dock?: HTMLDivElement | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [wide, setWide] = useState(() => window.innerWidth >= 1360);
  const inline = wide && !!dock;
  useLayoutEffect(() => {
    if (!dock) return;
    const media = window.matchMedia('(min-width: 1360px)');
    const update = () => setWide(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [dock]);
  useEffect(() => {
    if (inline) return;
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [inline]);
  const body = <div className="h-full flex flex-col">
      <header className="flex items-center gap-3 px-5 py-3 border-b border-line">
        <h2 className="flex-1 truncate text-[15px] font-semibold">{title}</h2>
        <Button size="sm" variant="ghost" aria-label={tr("关闭") + title} onClick={close}><X size={16}/></Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-5 py-4 space-y-4 [overflow-wrap:anywhere]">{children}</div>
      {error && <p role="alert" className="shrink-0 text-xs text-err bg-err-soft px-5 py-2 max-h-24 overflow-auto break-all">{error}</p>}
      {footer && <footer className="flex gap-2 items-center px-5 py-3 border-t border-line shrink-0">{footer}</footer>}
    </div>;
  if (inline) return createPortal(<div className="h-full text-[13px]" data-work-group="" aria-label={title}
    role="complementary" onKeyDown={e=>{if (e.key==='Escape') close();}}>{body}</div>,dock);
  return createPortal(<dialog ref={ref} onCancel={close} aria-label={title} data-work-group=""
    onKeyDown={e => e.stopPropagation()}
    className="app-no-drag fixed inset-y-0 right-0 ml-auto h-full max-h-full w-[514px] max-w-[94vw] bg-canvas text-ink border-l border-line shadow-2xl backdrop:bg-black/25 text-[13px]">{body}</dialog>, document.body);
}
