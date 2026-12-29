import { tr } from '../../i18n/index.js';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../ui/Button';

export const selectStyle = 'min-w-0 max-w-full truncate rounded-lg border border-line bg-surface text-xs text-ink h-7 px-2 cursor-pointer';

export function Panel({ title, children, close, wide, busy }: {
  title: string; children: ReactNode; close: () => void; wide?: boolean; busy?:boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();if(!busy) close();}} onKeyDown={e => e.stopPropagation()}
      className={'app-no-drag fixed m-auto max-h-[92vh] bg-surface text-ink border border-line rounded-2xl shadow-2xl backdrop:bg-black/35 text-[13px] ' +
        (wide ? 'w-[92vw] h-[88vh]' : 'w-[480px] max-w-[92vw]')}>
      <div className={'flex flex-col ' + (wide ? 'gap-4 p-5 h-full' : 'gap-2.5 p-4')}>
        <header className="flex items-center gap-3">
          <h2 className="flex-1 font-semibold text-[15px] truncate">{title}</h2>
          <Button disabled={busy} aria-label={tr("关闭") + title} size="sm" variant="ghost" onClick={close}><X size={16}/></Button>
        </header>
        {children}
      </div>
    </dialog>, document.body);
}
