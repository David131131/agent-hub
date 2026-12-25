import { tr, language } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import {
  NotebookTabs,
  BookmarkPlus,
  Check,
  Pencil,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  categories,
  memoryLimit,
  privateText,
  type MemoryBook,
  type MemoryChange,
  type MemoryDraft,
  type MemoryItem,
} from '../../../src/core/memory';
import type { HubClient } from '../shared/client';
import { StoragePanel } from './StoragePanel';
import { Button } from './ui/Button';

type Props = { client: HubClient; dir: string; name: string; busy: boolean; seed?: string; close: () => void };
type Edit = MemoryDraft & { id?: string };
const createDraft = (text = ''): Edit => ({ text, category: 'fact', enabled: true, pinned: false });
const tones = {
  decision: 'bg-activity-soft text-activity',
  fact: 'bg-hover text-ink-secondary',
  preference: 'bg-ok-soft text-ok',
  todo: 'bg-warn-soft text-warn',
};

export function MemoryButton({ open }: { open: () => void }) {
  return (
    <Button size="sm" variant="ghost" className="whitespace-nowrap" title={tr("项目记忆与存储管理")} onClick={open}>
      <NotebookTabs size={15} />
      <span className="max-[1040px]:sr-only">{tr("记忆")}</span>
    </Button>
  );
}

function Editor({
  draft,
  edit,
  save,
  cancel,
  disabled,
}: {
  draft: Edit;
  edit: (d: Edit) => void;
  save: () => void;
  cancel: () => void;
  disabled: boolean;
}) {
  const secret = privateText(draft.text);
  const length = draft.text.trim().length;
  return (
    <div className="mt-5">
      <div className="font-semibold mb-3">{draft.id ? tr("编辑记忆") : tr("新建记忆")}</div>
      <div className="flex items-center gap-1.5 mb-3">
        {Object.entries(categories).map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            aria-pressed={draft.category === key}
            variant={draft.category === key ? 'secondary' : 'ghost'}
            onClick={() => edit({ ...draft, category: key as Edit['category'] })}
          >
            {label}
          </Button>
        ))}
      </div>
      <textarea
        autoFocus
        aria-label={tr("记忆内容")}
        className="block w-full min-h-32 border border-line-strong rounded-xl p-3 resize-y bg-canvas text-ink leading-relaxed"
        rows={5}
        value={draft.text}
        placeholder={tr("例如，界面默认使用简体中文，日期按年、月、日显示。")}
        onChange={(e) => edit({ ...draft, text: e.target.value })}
      />
      <div className="flex justify-between gap-3 items-start mt-2 text-xs text-ink-muted">
        <span className={secret || length > memoryLimit ? 'text-err' : ''}>
          {secret
            ? tr("可能包含密钥或凭据，请移除敏感内容后再保存。")
            : length > memoryLimit
              ? tr("请精简内容，原文不会被自动截断。")
              : tr("保存后可用于后续对话和任务。请勿写入密码、密钥或私人信息。")}
        </span>
        <span className="tabular-nums">
          {length}/{memoryLimit}
        </span>
      </div>
      <div className="mt-5 flex items-center gap-2">
        <label className="mr-auto flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.pinned}
            onChange={(e) => edit({ ...draft, pinned: e.target.checked })}
          />
          {tr("置顶，优先使用")}
        </label>
        <Button onClick={cancel}>{tr("取消")}</Button>
        <Button variant="primary" disabled={disabled || !length || secret || length > memoryLimit} onClick={save}>
          <Check size={15} />
          {tr("保存记忆")}
        </Button>
      </div>
    </div>
  );
}

export function MemoryDialog({ client, dir, name, busy, seed, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, select] = useState<'memory' | 'storage'>('memory');
  const [book, setBook] = useState<MemoryBook>();
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [draft, edit] = useState<Edit | undefined>(() => (seed ? createDraft(seed) : undefined));
  const [error, setError] = useState('');
  const [query, search] = useState('');
  const [remove, ask] = useState<string>();
  const disabled = busy || saving;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let alive = true;
    setError('');
    client.getMemory(dir).then(
      (next) => {
        if (alive) setBook(next);
      },
      (err) => {
        if (alive) setError(String(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [client, dir, revision]);
  async function commit(action: MemoryChange['action']) {
    if (!book || disabled) return;
    setSaving(true);
    setError('');
    try {
      setBook(await client.changeMemory(dir, { action, revision: book.revision }));
      if (draft) search('');
      edit(undefined);
      ask(undefined);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }
  function save({ id, text, enabled, pinned, category }: Edit) {
    void commit({ type: 'save', id, value: { text, enabled, pinned, category } });
  }
  const items = (book?.items ?? [])
    .filter((i) => (categories[i.category] + i.text).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const button = (label: string, icon: React.ReactNode, action: () => void) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      className="cursor-pointer p-1.5 text-ink-muted hover:text-ink rounded-md hover:bg-hover disabled:opacity-40 disabled:cursor-not-allowed"
      onClick={action}
    >
      {icon}
    </button>
  );
  function row(item: MemoryItem) {
    return (
      <li key={item.id} className="py-3">
        <div className="flex items-center gap-2">
          <span className={'text-[11px] px-2 py-0.5 rounded-md font-medium ' + tones[item.category]}>
            {categories[item.category]}
          </span>
          {item.pinned && (
            <span className="text-xs text-activity inline-flex gap-1 items-center">
              <Pin size={12} />
              {tr("置顶")}
            </span>
          )}
          {!item.enabled && <span className="text-xs text-ink-muted">{tr("已暂停")}</span>}
          <span className="text-[11px] text-ink-muted mr-auto">
            {new Date(item.updatedAt).toLocaleDateString(language())}
          </span>
          {remove === item.id ? (
            <>
              <span className="text-xs text-err">{tr("删除这条记忆？")}</span>
              <Button size="sm" variant="ghost" onClick={() => ask(undefined)}>
                {tr("取消")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={disabled}
                onClick={() => void commit({ type: 'remove', id: item.id })}
              >
                {tr("确认删除")}
              </Button>
            </>
          ) : (
            <div className="flex items-center gap-0.5">
              {button(item.pinned ? tr("取消置顶") : tr("置顶"), item.pinned ? <PinOff size={14} /> : <Pin size={14} />, () =>
                save({ ...item, pinned: !item.pinned }),
              )}
              {button(
                item.enabled ? tr("暂停此条") : tr("启用此条"),
                item.enabled ? <Pause size={14} /> : <Play size={14} />,
                () => save({ ...item, enabled: !item.enabled }),
              )}
              {button(tr("编辑记忆"), <Pencil size={14} />, () => {
                edit(item);
                ask(undefined);
              })}
              {button(tr("删除记忆"), <Trash2 size={14} />, () => ask(item.id))}
            </div>
          )}
        </div>
        <p
          className={
            'mt-1 leading-relaxed whitespace-pre-wrap wrap-anywhere ' + (item.enabled ? 'text-ink' : 'text-ink-muted')
          }
        >
          {item.text}
        </p>
      </li>
    );
  }
  return (
    <dialog
      ref={dialog}
      aria-label={tr("记忆与存储")}
      onCancel={(e) => {
        if (saving) e.preventDefault();
        else close();
      }}
      className="app-no-drag m-auto w-[660px] max-w-[94vw] max-h-[90vh] rounded-2xl px-6 py-5 text-ink text-[13px] bg-surface border border-line backdrop:bg-black/25 shadow-2xl overflow-y-auto"
    >
      <div className="flex items-center gap-2.5">
        <NotebookTabs size={18} className="shrink-0 text-activity" />
        <h2 className="font-semibold text-base whitespace-nowrap">{tr("记忆与存储")}</h2>
        <span className="text-ink-muted truncate mr-auto">{name}</span>
        <button
          title={tr("关闭")}
          aria-label={tr("关闭记忆与存储")}
          disabled={saving}
          onClick={close}
          className="text-ink-muted cursor-pointer hover:text-ink p-1"
        >
          <X size={17} />
        </button>
      </div>
      <div className="flex gap-5 mt-3 border-b border-line">
        {(['memory', 'storage'] as const).map((key) => (
          <button
            key={key}
            onClick={() => {
              select(key);
              ask(undefined);
            }}
            aria-pressed={tab === key}
            disabled={saving}
            className={
              'border-b-2 -mb-px py-2.5 cursor-pointer font-medium ' +
              (tab === key ? 'text-ink border-ink' : 'text-ink-muted border-transparent hover:text-ink')
            }
          >
            {key === 'memory' ? tr("项目记忆") : tr("存储管理")}
          </button>
        ))}
      </div>
      {busy && <div className="mt-3 text-warn text-xs">{tr("项目正在工作，结束后可以修改记忆或清理存储。")}</div>}
      {tab === 'storage' ? (
        <StoragePanel client={client} dir={dir} disabled={disabled} setSaving={setSaving} />
      ) : (
        <>
          {error && (
            <div role="alert" className="flex mt-4 gap-2 items-center text-err wrap-anywhere">
              {error}
              <Button size="sm" disabled={saving} onClick={() => refresh((r) => r + 1)}>
                <RefreshCw size={13} />
                {tr("刷新")}
              </Button>
            </div>
          )}
          {!book ? (
            !error && <div className="py-8 text-ink-muted text-center">{tr("正在读取项目记忆…")}</div>
          ) : draft ? (
            <Editor
              draft={draft}
              edit={edit}
              save={() => save(draft)}
              cancel={() => {
                edit(undefined);
                setError('');
              }}
              disabled={disabled}
            />
          ) : (
            <>
              <div className="flex items-center gap-4 justify-between py-4">
                <div>
                  <div className="font-medium mb-1">
                    {book.enabled ? tr("跨对话使用记忆") : tr("项目记忆已暂停")}
                    <span className="ml-2 text-ink-muted font-normal text-xs">{book.items.length} / 100</span>
                  </div>
                  <p className="text-xs leading-5 text-ink-muted">
                    {book.enabled
                      ? tr("只保存你确认的内容。每次最多向本项目的 Agent 发送 8 条，优先置顶和相关内容。")
                      : tr("暂停期间不再向 Agent 添加项目记忆，已发送的历史内容会保留。")}
                  </p>
                </div>
                <button
                  role="switch"
                  aria-checked={book.enabled}
                  aria-label={tr("跨对话使用记忆")}
                  disabled={disabled}
                  onClick={() => void commit({ type: 'toggle', enabled: !book.enabled })}
                  className={
                    'cursor-pointer shrink-0 p-0.5 w-9 h-5 rounded-full disabled:opacity-50 ' +
                    (book.enabled ? 'bg-ok' : 'bg-active')
                  }
                >
                  <span
                    className={
                      'block size-4 shadow-sm bg-white rounded-full transition-transform ' +
                      (book.enabled ? 'translate-x-4' : '')
                    }
                  />
                </button>
              </div>
              <div className="flex gap-2 items-center mb-1">
                <label className="flex gap-2 items-center rounded-lg bg-canvas border border-line px-3 h-8.5 grow text-ink-muted">
                  <Search size={14} />
                  <input
                    aria-label={tr("搜索记忆")}
                    placeholder={tr("搜索记忆或分类")}
                    className="outline-none text-ink w-full bg-transparent"
                    value={query}
                    onChange={(e) => {
                      search(e.target.value);
                      ask(undefined);
                    }}
                  />
                </label>
                <Button
                  variant="primary"
                  disabled={disabled || book.items.length >= 100}
                  onClick={() => {
                    edit(createDraft());
                    ask(undefined);
                  }}
                >
                  <Plus size={15} />
                  {tr("新建记忆")}
                </Button>
              </div>
              {items.length ? (
                <ul className="divide-y divide-line max-h-[42vh] overflow-y-auto">{items.map(row)}</ul>
              ) : (
                <div className="text-center text-ink-muted py-10">
                  <BookmarkPlus className="mx-auto mb-3" size={24} />
                  <div className="font-medium text-ink mb-1">
                    {query ? tr("没有匹配的记忆") : tr("保存项目决策，供后续会话参考")}
                  </div>
                  {query ? tr("请更换关键词或分类。") : tr("新建一条记忆，或将鼠标移到聊天消息上，点击书签后编辑保存。")}
                </div>
              )}
            </>
          )}
        </>
      )}
    </dialog>
  );
}
