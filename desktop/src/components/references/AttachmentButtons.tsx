import { Paperclip, X } from 'lucide-react';
import { useRef } from 'react';
import { tr } from '../../i18n/index.js';
import type { AgentId } from '../../shared/types';
import { extensions, fileAccept, formats, sizeLabel } from './model';
import { ReferencePicker, type ReferencePickerProps } from './ReferencePicker';

export function AttachmentButtons(props: ReferencePickerProps & { member: AgentId; recipient: string }) {
  const { onAdd, disabled, files, limit = 5 } = props;
  const input = useRef<HTMLInputElement>(null);
  const allowed = extensions(props);
  if (!allowed.length) return null;
  return <>
    <input hidden type="file" ref={input} multiple disabled={disabled || files.length >= limit}
      accept={fileAccept(allowed)} onChange={e => {
        const picked = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (picked.length) onAdd(picked);
      }}/>
    <button type="button" aria-label={tr("添加附件")} disabled={disabled || files.length >= limit}
      className="grid place-items-center size-8 rounded-full text-ink-secondary hover:bg-active hover:text-ink disabled:opacity-45 shrink-0 cursor-pointer disabled:cursor-not-allowed"
      title={tr("仅发给 {0} · {1} · 最多 {2} 个",props.recipient,formats(allowed),limit)}
      onClick={() => input.current?.click()}><Paperclip size={15}/></button>
    <ReferencePicker {...props}/>
  </>;
}

export function AttachmentChips({ files, disabled, remove }: {
  files: readonly File[]; disabled: boolean; remove: (index: number) => void;
}) {
  if (!files.length) return null;
  return <div className="flex flex-wrap gap-1.5 mb-1.5 max-h-24 overflow-y-auto">
    {files.map((file, i) => <button type="button" key={i} aria-label={tr("移除 ") + file.name}
      title={tr("移除 ") + file.name} disabled={disabled} onClick={() => remove(i)}
      className="min-w-0 max-w-full inline-flex items-center gap-1.5 rounded-lg bg-hover hover:bg-active cursor-pointer disabled:cursor-not-allowed px-2 py-1 text-xs">
      <span className="truncate">{file.name}</span>
      <span className="shrink-0 text-ink-muted text-[11px]">{sizeLabel(file.size)}</span>
      <X size={12} className="shrink-0"/>
    </button>)}
  </div>;
}
