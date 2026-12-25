import { tr, language } from '../i18n/index.js';
import { PageContext, TitleSlot, useWorkbench, useWorkbenchTarget } from './workbench';
import { useContext, useLayoutEffect } from 'react';
import { shortcut } from '../shared/platform';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, History, MessageSquare, Pencil, Search, SquarePen, X } from 'lucide-react';
import type { ConversationSummary } from '../shared/types';
import { Button } from './ui/Button';

export interface ConversationControls {
  id: string;
  title: string;
  busy: boolean;
  canCreate: boolean;
  list: (query: string) => Promise<ConversationSummary[]>;
  select: (row: ConversationSummary) => void;
  create: () => void;
  rename: (title: string) => void;
}

export function dateLabel(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString(language(), {
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim().replace(/\s+/g, ' ');
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (!needle || index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark className="bg-gemini-soft text-gemini font-semibold rounded-sm">
        {text.slice(index, index + needle.length)}
      </mark>
      {text.slice(index + needle.length)}
    </>
  );
}

function HistoryDialog({
  id,
  list,
  select,
  close,
}: Pick<ConversationControls, 'id' | 'list' | 'select'> & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<(ConversationSummary & {pendingAssistance?:number;interruptedAssistance?:number})[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState(0);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector('input')?.focus();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(
      () => {
        list(query)
          .then((items) => {
            if (!current) return;
            setRows(items);
            setCursor(0);
          })
          .catch(() => {
            if (current) setError(tr("暂时无法读取对话历史，请检查工作区目录。"));
          })
          .finally(() => {
            if (current) setLoading(false);
          });
      },
      query ? 140 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [list, query]);

  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows]);
  const choose = (row: ConversationSummary) => {
    close();
    select(row);
  };
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={tr("对话历史")}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className="m-auto w-[560px] max-w-[90vw] p-0 border-0 rounded-2xl elevated-panel text-ink backdrop:bg-black/25"
    >
      <div className="flex flex-col max-h-[min(72vh,600px)]">
        <div className="flex items-center gap-2 px-5 pt-4 pb-3">
          <History className="w-4 h-4 text-ink-secondary" />
          <h2 className="font-semibold text-sm">{tr("对话历史")}</h2>
          <span className="text-[11px] text-ink-muted">{tr("当前项目")}</span>
          <button
            onClick={close}
            aria-label={tr("关闭对话历史")}
            className="ml-auto p-1 text-ink-muted hover:bg-hover rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <label className="flex items-center gap-2 px-3 mx-4 mb-3 h-10 shrink-0 rounded-xl bg-canvas border border-line focus-within:border-line-strong">
          <Search className="w-4 h-4 text-ink-muted" />
          <input
            type="search"
            aria-label={tr("搜索对话")}
            value={query}
            placeholder={tr("搜索标题、消息或计划内容")}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !rows.length || loading || error) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                choose(rows[cursor]);
              }
            }}
            className="flex-1 min-w-0 outline-none bg-transparent placeholder:text-ink-muted text-[13px]"
          />
        </label>
        <div className="overflow-y-auto min-h-0 px-2 pb-2" aria-live="polite">
          {error || loading || rows.length === 0 ? (
            <div className="text-center py-10 px-4 text-[13px] text-ink-muted">
              {error || (loading ? tr("正在查找…") : tr("未找到匹配的对话，请更换关键词。"))}
            </div>
          ) : (
            rows.map((row, i) => (
              <button
                type="button"
                key={row.id}
                ref={i === cursor ? selected : undefined}
                onClick={() => choose(row)}
                onFocus={() => setCursor(i)}
                className={`group flex items-center gap-3 w-full px-3 py-3 text-left rounded-xl cursor-pointer hover:bg-hover ${i === cursor ? 'bg-active' : ''}`}
              >
                <MessageSquare className="w-4 h-4 shrink-0 text-ink-muted" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-medium">
                      <Highlight text={row.title} query={query} />
                    </span>
                    {row.id === id && (
                      <span className="inline-flex items-center gap-0.5 shrink-0 text-[10.5px] text-ok">
                        <Check className="w-3 h-3" />
                        {tr("当前")}
                      </span>
                    )}
                    {!!row.pendingAssistance && <span className="text-warn shrink-0 text-[11px]">{tr("待协助 ")}{row.pendingAssistance}</span>}
                    {!!row.interruptedAssistance && <span className="text-warn shrink-0 text-[11px]">{tr("待恢复 ")}{row.interruptedAssistance}</span>}
                    {row.pending > 0 && (
                      <span className="shrink-0 text-[10.5px] rounded-md bg-warn-soft text-warn px-1.5">
                        {row.pending}{tr(" 项待确认")}
                      </span>
                    )}
                    <span className="ml-auto text-[11px] text-ink-muted shrink-0">{dateLabel(row.updatedAt)}</span>
                  </span>
                  <span className="flex gap-2 text-xs mt-1 text-ink-muted">
                    <span className="shrink-0">{row.count}{tr(" 条")}</span>
                    <span className="truncate">
                      <Highlight text={row.snippet || tr("暂无消息")} query={query} />
                    </span>
                  </span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0 text-ink-muted" />
              </button>
            ))
          )}
        </div>
        <div className="border-t border-line px-5 py-2.5 flex items-center justify-between text-[11px] text-ink-muted">
          <span>{loading || error ? '' : tr("共 {0} 段对话", rows.length)}</span>
          <span>{tr("↑ ↓ 选择　↵ 打开　Esc 关闭")}</span>
        </div>
      </div>
    </dialog>
  );
}

export function ConversationBar({ id, title, busy, canCreate, list, select, create, rename }: ConversationControls) {
  const shell=useWorkbench();
  const page=useContext(PageContext);
  const host=shell?.lead;
  useWorkbenchTarget(shell?.dir && !page ? {kind:'lead',dir:shell.dir,id} : undefined);
  useLayoutEffect(()=>{
    if (!host) return;
    const controls={id,title,busy,canCreate,list,select,create,rename};
    host.current=controls;
    return ()=>{if(host.current===controls) host.current=null;};
  });
  const [open, setOpen] = useState(false);
  useEffect(()=>{
    if (!shell?.command || page || shell.command.dir!==shell.dir) return;
    shell.consume();
    if (shell.command.type==='new') {
      if (!busy && canCreate) create();
    } else setOpen(true);
  },[shell?.command,page]);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  useLayoutEffect(()=>{setEditing(false);setOpen(false);},[page,id,shell?.dir]);
  useEffect(() => {
    if (shell && page) return;
    const keyboard = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.defaultPrevented &&
        (e.key.toLowerCase() === 'k' || (e.altKey && e.code === 'KeyK')) &&
        (e.altKey || !document.querySelector('[data-session-switcher]')) &&
        !e.isComposing &&
        !busy &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [busy,!!shell,page]);

  if (shell && page && page!=='lead') return null;
  return (
    <TitleSlot>
    <div className={shell?'min-w-0 flex-1':'shrink-0 px-6 pt-1 pb-0.5'}>
      <div className={shell?'flex items-center gap-2':'flex items-center gap-2 max-w-[780px] mx-auto'}>
        {shell && <span className="text-ink-muted shrink-0">{tr("主线")}</span>}
        {editing ? (
          <form
            className="flex items-center gap-1 min-w-0 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (!value.trim() || busy) return;
              if (value.trim() !== title) rename(value.trim());
              setEditing(false);
            }}
          >
            <input
              autoFocus
              onFocus={(e) => e.target.select()}
              aria-label={tr("对话标题")}
              value={value}
              maxLength={80}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) setEditing(false);
              }}
              className="min-w-0 flex-1 border border-line-strong rounded-lg bg-surface px-2 py-1 text-[13px] focus:outline-none"
            />
            <Button type="submit" variant="ghost" size="sm" aria-label={tr("保存标题")} disabled={!value.trim() || busy}>
              <Check className="w-4 h-4" />
            </Button>
            <Button type="button" variant="ghost" size="sm" aria-label={tr("取消重命名")} onClick={() => setEditing(false)}>
              <X className="w-4 h-4" />
            </Button>
          </form>
        ) : (
          <button
            className="group min-w-0 flex items-center gap-1.5 text-ink-secondary hover:text-ink disabled:cursor-default cursor-pointer text-[13px] font-medium"
            onClick={() => {
              setValue(title);
              setEditing(true);
            }}
            title={tr("重命名对话")}
            aria-label={tr("重命名对话，{0}", title)}
            disabled={busy}
          >
            <span className="truncate">{title}</span>
            <Pencil className="w-3 h-3 text-ink-muted shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
          </button>
        )}
        {(!shell || !page) && <div className="ml-auto shrink-0 flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setOpen(true)}
            title={busy ? tr("当前任务结束后可切换对话") : tr("搜索和切换对话 ({0}Alt + K)", shortcut)}
          >
            <History className="w-3.5 h-3.5" />
            <span className="text-xs">{tr("对话历史")}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={tr("新对话")}
            disabled={busy || !canCreate}
            onClick={create}
            title={tr("保留当前记录，开启新对话")}
          >
            <SquarePen className="w-3.5 h-3.5" />
          </Button>
        </div>}
      </div>
      {open && <HistoryDialog id={id} list={list} select={select} close={() => setOpen(false)} />}
    </div>
    </TitleSlot>
  );
}
