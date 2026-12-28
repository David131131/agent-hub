import { useRef, useState, useEffect } from 'react';
import { History } from 'lucide-react';
import { tr } from '../../i18n';
import { detail, type FileBook } from './book';
import type { PerformanceClient, RecoverySummary } from '../../shared/scale';

export function RecoveryShelf({
  book,
  client,
  ready,
  onRestore,
}: {
  book: FileBook;
  client: PerformanceClient;
  ready: boolean;
  onRestore: () => void;
}) {
  const [items, show] = useState<RecoverySummary[]>([]);
  const [expanded, set] = useState(false);
  const [busy, change] = useState(false);
  const [warning, warn] = useState('');
  const active = useRef<symbol | undefined>(undefined);
  const command = client.editorRecovery;
  const source = book.source;
  useEffect(() => {
    const key = (active.current = Symbol());
    if (command)
      void command({ type: 'list', source })
        .then((res) => {
          if (active.current === key && res.ok)
            show((res.items ?? []).filter((item) => !book.recovery?.active(item.id)));
        })
        .catch(() => {});
    return () => {
      active.current = undefined;
    };
  }, [book, command, source]);
  const pending = useRef(false);
  const select = async (item: RecoverySummary, forget = false) => {
    if (pending.current || !command || !ready || book.loading || !active.current) return;
    if (forget && !window.confirm(tr('删除「{0}」的本机恢复副本？项目文件不会改变。', item.path))) return;
    const key = active.current;
    pending.current = true;
    change(true);
    warn('');
    try {
      const reply = await command({ type: forget ? 'forget' : 'read', id: item.id, source });
      if (active.current !== key) return;
      if (!reply.ok) throw Error(tr('无法读取此副本，请核对文件和项目。'));
      if (!forget) {
        if (reply.draft?.id !== item.id || reply.draft.path !== item.path)
          throw Error(tr('恢复副本已变化，请重新打开工作区。'));
        await book.restore(reply.draft);
        if (active.current !== key) return;
        onRestore();
      }
      show((rows) => rows.filter((r) => r.id !== item.id));
    } catch (e) {
      if (active.current === key) warn(detail(e));
    } finally {
      pending.current = false;
      if (active.current === key) change(false);
    }
  };
  const problem = book.active && book.recovery?.issue(book.active);
  if (!items.length && !problem) return null;
  return (
    <div
      data-recovery-shelf=""
      className="shrink-0 px-3 py-2 bg-activity-soft border-b border-line text-xs text-ink-secondary"
    >
      {problem && (
        <p role="status" className="text-warn">
          {problem === 'limit'
            ? tr('本文件超出恢复容量，请及时保存。')
            : problem === 'restricted'
              ? tr('出于隐私或权限限制，本文件未创建新的恢复副本。')
              : tr('无法更新本机恢复副本，请手动保存。')}
        </p>
      )}
      {items.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            className="flex w-full gap-2 items-center cursor-pointer"
            onClick={() => set((v) => !v)}
          >
            <History size={14} />
            <span className="flex-1 text-left">{tr('未保存的编辑 · {0}', items.length)}</span>
            <span className="underline">{expanded ? tr('收起') : tr('查看恢复副本')}</span>
          </button>
          {expanded && (
            <div className="max-h-32 overflow-y-auto mt-1">
              {items.map((item) => (
                <div key={item.id} className="flex items-center gap-3 py-1">
                  <span className="flex-1 min-w-0 truncate" title={item.path}>
                    {item.path}
                  </span>
                  <span className="text-ink-muted" title={new Date(item.at).toLocaleString()}>
                    {new Date(item.at).toLocaleTimeString()}
                  </span>
                  <button
                    type="button"
                    className="hover:underline cursor-pointer"
                    disabled={!ready || busy || book.loading}
                    onClick={() => void select(item, true)}
                  >
                    {tr('删除副本')}
                  </button>
                  <button
                    type="button"
                    className="text-ink font-medium underline cursor-pointer"
                    disabled={!ready || busy || book.loading}
                    onClick={() => void select(item)}
                  >
                    {tr('恢复到编辑器')}
                  </button>
                </div>
              ))}
              {warning && (
                <p role="alert" className="text-err">
                  {warning}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
