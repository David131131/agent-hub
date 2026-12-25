import { tr } from '../../i18n/index.js';
import { useRef, useState } from 'react';
import { FileText, Paperclip, X } from 'lucide-react';
import type { Card } from './displayState';
import type { Draft } from './useAssistance';

export function optionsFor(card: Card) {
  return card.query.kind === 'choice' ? (card.query.options ?? []) : [];
}

export function toggleChoice(card: Card, draft: Draft, index: number): Partial<Draft> {
  const { selection } = draft;
  const custom = index === optionsFor(card).length;
  // Keep the inactive text in memory, but never submit a deselected custom answer.
  const swap = { text: draft.inactiveText ?? '', inactiveText: draft.text };
  if (custom) {
    if (card.query.multiple) return { ...swap, custom: !draft.custom };
    return draft.custom ? {} : { ...swap, custom: true, selection: [] };
  }
  if (!card.query.multiple) return { ...(draft.custom ? swap : {}), selection: [index], custom: false };
  return {
    selection: selection.includes(index)
      ? selection.filter((i) => i !== index)
      : [...selection, index].sort((a, b) => a - b),
  };
}

export async function readAttachment(file: File) {
  if (!/^.{1,150}\.(txt|md|csv|json)$/i.test(file.name))
    throw new Error(tr("请选择 TXT、Markdown、CSV 或 JSON 文本文件。"));
  if (file.size > 8000) throw new Error(tr("文件超过 8,000 字节，请截取需要的内容再添加。"));
  const text = await file.text();
  if (!text.trim() || text.includes('\0') || new TextEncoder().encode(text).length > 8000)
    throw new Error(tr("请使用有内容的 UTF-8 文本文件。"));
  return { name: file.name, text };
}

export function AnswerEditor({
  card,
  draft,
  edit,
  disabled,
  reading,
  attach,
  remove,
}: {
  card: Card;
  draft: Draft;
  edit: (patch: Partial<Draft>) => void;
  disabled: boolean;
  reading: boolean;
  attach: (files: FileList) => void;
  remove: () => void;
}) {
  const { query } = card;
  const options = optionsFor(card);
  const area = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);
  const file = draft.file;
  if (!['choice', 'input', 'manual'].includes(query.kind)) return null;
  return (
    <fieldset disabled={disabled} className="space-y-2 min-w-0">
      {!!options.length && (
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="mb-1 text-[11.5px] text-ink-muted">
            {query.multiple ? tr("可多选 · 已选 ") + (draft.selection.length + Number(!!draft.custom)) + tr(" 项") : tr("单选")}{tr(" · 按数字选择")}
          </legend>
          {[...options, tr("其他方案")].map((option, i) => {
            const custom = i === options.length;
            const selected = custom ? !!draft.custom : draft.selection.includes(i);
            return (
              <label
                key={i}
                className={
                  'help-option flex items-center gap-2.5 rounded-lg px-3 py-1.5 cursor-pointer text-[13px] border ' +
                  (selected ? 'bg-activity-soft border-activity/50 font-medium' : 'border-line hover:bg-hover')
                }
              >
                <input
                  className="size-3.5 shrink-0 accent-accent"
                  name={card.id}
                  data-choice={i}
                  type={query.multiple ? 'checkbox' : 'radio'}
                  checked={selected}
                  onChange={() => {
                    edit(toggleChoice(card, draft, i));
                    if (custom && !selected) area.current?.focus();
                  }}
                />
                <span className="flex-1 min-w-0">{option}</span>
                <kbd className="text-[10.5px] text-ink-muted rounded px-1.5 bg-hover">{i + 1}</kbd>
              </label>
            );
          })}
        </fieldset>
      )}
      <div className="rounded-xl border border-line bg-canvas focus-within:border-activity px-3 py-2">
        <textarea
          ref={area}
          rows={query.kind === 'choice' ? 1 : 2}
          maxLength={1800}
          aria-label={tr("回复协助请求")}
          placeholder={
            draft.custom ? tr("写下你的方案…") : query.kind === 'input' ? tr("输入资料或拖入文本文件…") : tr("补充说明（可选）")
          }
          value={draft.text}
          onChange={(e) => edit({ text: e.target.value })}
          className="block w-full bg-transparent text-[13px] leading-5 resize-y max-h-[18vh] min-h-6 [field-sizing:content] outline-none placeholder:text-ink-muted"
        />
        {file && (
          <div className="my-1.5">
            <div className="flex gap-1 items-center text-xs bg-hover rounded-lg px-2 py-1">
              <button
                type="button"
                onClick={() => setPreview((v) => !v)}
                aria-expanded={preview}
                className="inline-flex items-center gap-2 min-w-0 cursor-pointer"
              >
                <FileText size={14} className="shrink-0" />
                <span className="truncate">{file.name}</span>
                <span className="whitespace-nowrap text-ink-muted">
                  {new TextEncoder().encode(file.text).length} B · {preview ? tr("收起") : tr("预览")}
                </span>
              </button>
              <button aria-label={tr("移除资料")} type="button" className="ml-auto p-1 cursor-pointer" onClick={remove}>
                <X size={13} />
              </button>
            </div>
            {preview && <pre className="text-[11.5px] whitespace-pre-wrap max-h-24 overflow-auto p-2">{file.text}</pre>}
          </div>
        )}
        <div className="flex items-center text-[11px] gap-2 mt-1 text-ink-muted">
          {query.kind === 'input' && (
            <>
              <label className="inline-flex items-center gap-1 text-ink-secondary cursor-pointer focus-within:ring-1 rounded">
                <Paperclip size={13} />
                {reading ? tr("正在读取…") : file ? tr("替换资料") : tr("添加资料")}
                <input
                  className="sr-only"
                  aria-label={tr("添加文本资料")}
                  type="file"
                  accept=".txt,.md,.csv,.json"
                  disabled={disabled || reading}
                  onChange={(e) => {
                    if (e.target.files?.length) attach(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <span>{tr("TXT、MD、CSV、JSON · 8 KB 内")}</span>
            </>
          )}
          {query.kind === 'choice' && <span>{tr("回复将发送给当前成员，请勿提供密码或密钥")}</span>}
          <span className="ml-auto tabular-nums">{draft.text.length} / 1800</span>
        </div>
      </div>
    </fieldset>
  );
}
