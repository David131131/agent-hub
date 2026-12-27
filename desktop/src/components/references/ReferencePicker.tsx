import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Library } from 'lucide-react';
import { tr } from '../../i18n/index.js';
import type { ReferenceClient, ReferenceCommand, ReferenceResult } from '../../shared/references.js';
import { atTrigger, extensions, sameFiles, type Restrictions } from './model';
import { ReferenceDialog } from './ReferenceDialog';

type WithoutProject<T> = T extends unknown ? Omit<T, 'projectKey'> : never;
export type Request = (command: WithoutProject<ReferenceCommand>) => Promise<ReferenceResult>;
const LibraryContext = createContext<{ key: string; projectKey: string; request: Request } | null>(null);

export function ReferenceProvider({ dir, projectKey, client, children }: {
  dir?: string; projectKey?: string; client: ReferenceClient; children: ReactNode;
}) {
  const library = useMemo(() => {
    if (!dir || !projectKey || !client.references) return null;
    const request: Request = command => client.references!(dir, { ...command, projectKey });
    return { key: JSON.stringify([dir, projectKey]), projectKey, request };
  }, [dir, projectKey, client]);
  return <LibraryContext.Provider value={library}>{children}</LibraryContext.Provider>;
}

export type ReferencePickerProps = Restrictions & {
  scope: string;
  projectKey?: string;
  recipient?: string;
  files: readonly File[];
  onAdd: (files: File[]) => void;
  disabled?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
};

export function ReferencePicker(props: ReferencePickerProps) {
  const library = useContext(LibraryContext);
  if (!library || (props.projectKey && props.projectKey !== library.projectKey)) return null;
  const allowed = extensions(props);
  if (!allowed.length) return null;
  const identity = JSON.stringify([library.key, props.scope, props.member, props.mode, props.limit, allowed]);
  return <Trigger key={identity} {...props} allowed={allowed} request={library.request}/>;
}

function Trigger(props: ReferencePickerProps & { allowed: string[]; request: Request }) {
  const { inputRef, disabled } = props;
  const button = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  const latest = useRef(props);
  const literalNext = useRef(false);
  const fromKeyboard = useRef(false);
  const visible = () => !!button.current?.getClientRects().length && !button.current.closest('[inert]');
  useLayoutEffect(() => {
    latest.current = props;
    if (open && (disabled || !visible())) toggle(false);
  });
  useLayoutEffect(() => {
    const input = inputRef?.current;
    if (!input || disabled || open) return;
    const onKey = (event: KeyboardEvent) => {
      if (literalNext.current) {
        if (event.key === 'Shift') return;
        literalNext.current = false;
        if (event.key === '@') return;
      }
      if (!atTrigger(event, input) || !visible()) return;
      event.preventDefault();
      fromKeyboard.current = true;
      toggle(true);
    };
    input.addEventListener('keydown', onKey);
    return () => input.removeEventListener('keydown', onKey);
  }, [disabled, inputRef, open]);
  useLayoutEffect(() => {
    const trigger = button.current;
    if (!open || !trigger) return;
    const observer = new ResizeObserver(() => { if (!visible()) toggle(false); });
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [open]);

  const close = (cancelled = true) => {
    // Escape, then @ inserts a literal at sign (for decorators or pasted code).
    literalNext.current = cancelled && fromKeyboard.current;
    toggle(false);
    requestAnimationFrame(() => {
      if (visible() && !document.querySelector('dialog[open]')) inputRef?.current?.focus();
    });
  };
  return <>
    <button ref={button} type="button" disabled={disabled} title={tr("素材库 · 输入 @ 打开")}
      aria-label={tr("素材库")} aria-haspopup="dialog" aria-expanded={open}
      className="app-no-drag size-8 shrink-0 rounded-full text-ink-secondary hover:bg-active hover:text-ink focus-visible:ring-2 focus-visible:ring-line-strong disabled:opacity-45 grid place-items-center cursor-pointer disabled:cursor-not-allowed"
      onClick={() => { fromKeyboard.current = false; toggle(true); }}><Library size={16}/></button>
    {open && !disabled && <ReferenceDialog {...props} close={close}
      add={(files, original) => {
        if (!visible() || latest.current.disabled || !sameFiles(original, latest.current.files))
          throw Error(tr("草稿附件已变化，请核对后重试。"));
        latest.current.onAdd(files);
        close(false);
      }}/>}
  </>;
}
