import { tr, language } from '../i18n/index.js';
import { ArtifactStorage } from './ArtifactStorage';
import { trash } from '../shared/platform';
import { useEffect, useState } from 'react';
import { RefreshCw, Trash2, HardDrive } from 'lucide-react';
import { fileSize, storageLabels, type ProjectStorage, type Retention, type StorageGroup } from '../shared/storage';
import type { HubClient } from '../shared/client';
import { Button } from './ui/Button';

const colors: Record<StorageGroup, string> = {
  snapshots: 'bg-activity',
  media: 'bg-teal-600',
  logs: 'bg-amber-500',
  chats: 'bg-violet-400',
  records: 'bg-zinc-400',
};
type Props = { client: HubClient; dir: string; disabled: boolean; setSaving: (busy: boolean) => void };
const groups = Object.keys(colors) as StorageGroup[];

export function StoragePanel({ client, dir, disabled, setSaving }: Props) {
  const [days, retention] = useState<Retention>(30);
  const [report, show] = useState<ProjectStorage>();
  const [tick, refresh] = useState(0);
  const [selection, select] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(50);
  useEffect(() => {
    let alive = true;
    setError('');
    show(undefined);
    select(new Set());
    setLimit(50);
    client.getStorage(dir, days).then(
      (result) => {
        if (alive) show(result);
      },
      (err) => {
        if (alive) setError(String(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [dir, client, days, tick]);
  const rows = report?.candidates ?? [];
  const total = report ? Object.values(report.totals).reduce((a, b) => a + b, 0) : 0;
  const selected = rows.filter((r) => selection.has(r.id));
  const visible = rows.slice(0, limit);
  const allVisible = !!visible.length && visible.every((r) => selection.has(r.id));
  async function clean() {
    if (disabled || !selected.length) return;
    setSaving(true);
    setNotice(tr("正在重新核对所选文件，请稍候…"));
    setError('');
    try {
      const result = await client.cleanStorage(
        dir,
        days,
        selected.map((r) => r.id),
      );
      if (!result.moved && !result.failed) {
        setNotice(tr("已取消，没有移走任何文件。"));
        return;
      }
      setNotice(
        tr("已将 {0} 项（{1}）移至{2}。", result.moved, fileSize(result.bytes), tr(trash)) +
          (result.failed ? tr("另有 ") + result.failed + tr(" 项未能移走，已保留。") : ''),
      );
      refresh((n) => n + 1);
    } catch (err) {
      setNotice('');
      setError(String(err));
      select(new Set());
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="mt-4">
      <div className="flex gap-2 items-center mb-2">
        <HardDrive className="text-ink-muted" size={16} />
        <h3 className="font-medium">{tr("本项目的本地数据")}</h3>
        <span className="font-semibold text-base tabular-nums mr-auto">{report ? fileSize(total) : ''}</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={(!report && !error) || disabled}
          onClick={() => {
            refresh((n) => n + 1);
            setNotice('');
          }}
        >
          <RefreshCw size={13} />
          {tr("刷新")}
        </Button>
      </div>
      {error && (
        <div role="alert" className="text-err py-2 wrap-anywhere">
          {error}
        </div>
      )}
      {!report ? (
        !error && <div className="py-8 text-center text-ink-muted">{tr("正在核对对话、任务和文件…")}</div>
      ) : (
        <>
          <div className="flex rounded-full bg-hover gap-px overflow-hidden h-2.5 mt-3 mb-4" aria-hidden>
            {groups.map(
              (g) => report.totals[g] > 0 && <div className={colors[g]} key={g} style={{ flex: report.totals[g] }} />,
            )}
          </div>
          <div className="grid grid-cols-2 gap-x-7 gap-y-2.5 text-xs">
            {groups.map((g) => (
              <div key={g} className="flex items-center gap-2">
                <span className={'size-2 rounded-full ' + colors[g]} />
                <span className="mr-auto text-ink-secondary">{storageLabels[g]}</span>
                <span className="tabular-nums">{fileSize(report.totals[g])}</span>
              </div>
            ))}
          </div>
          <ArtifactStorage key={dir + ':' + tick} client={client} dir={dir} disabled={disabled} setSaving={setSaving} />
          {report.incomplete && (
            <div className="text-xs text-warn mt-3">{tr("部分记录无法核对，统计可能不完整。无法确认用途的文件已保留。")}</div>
          )}
          <div className="mt-5 pt-4 border-t border-line flex items-center gap-2">
            <h3 className="font-semibold">{tr("可清理")}</h3>
            <span className="mr-auto text-ink-muted text-xs">
              {rows.length}{tr(" 项 · ")}{fileSize(rows.reduce((n, r) => n + r.size, 0))}
            </span>
            <select
              aria-label={tr("清理范围")}
              value={days}
              disabled={disabled}
              className="bg-canvas border border-line rounded-lg px-2 h-7 text-xs cursor-pointer"
              onChange={(e) => {
                retention(Number(e.target.value) as Retention);
                setNotice('');
              }}
            >
              {[7, 30, 90].map((n) => (
                <option key={n} value={n}>
                  {tr("超过 ")}{n}{tr(" 天")}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-ink-muted my-2 leading-5">
            {tr("仅列出已结束任务的旧日志、对话未引用的附件和已失效的快照。保留源文件、对话、用量、待审阅成果和撤销所需的数据。")}
          </p>
          {rows.length ? (
            <>
              <div className="max-h-[28vh] overflow-y-auto divide-y divide-line">
                {visible.map((r) => (
                  <label key={r.id} className="py-2.5 flex gap-3 items-center cursor-pointer text-xs">
                    <input
                      type="checkbox"
                      aria-label={r.name}
                      checked={selection.has(r.id)}
                      disabled={disabled || (!selection.has(r.id) && selection.size >= 500)}
                      onChange={() => {
                        setNotice('');
                        select((prev) => {
                          const next = new Set(prev);
                          if (next.has(r.id)) next.delete(r.id);
                          else next.add(r.id);
                          return next;
                        });
                      }}
                    />
                    <span className="text-ink-secondary shrink-0">{storageLabels[r.group]}</span>
                    <span className="truncate mr-auto" title={r.name}>
                      {r.name}
                    </span>
                    <span className="text-ink-muted tabular-nums">
                      {new Date(r.modified).toLocaleDateString(language())}
                    </span>
                    <span className="w-16 text-right tabular-nums">{fileSize(r.size)}</span>
                  </label>
                ))}
                {limit < rows.length && (
                  <Button variant="ghost" size="sm" onClick={() => setLimit((n) => n + 50)}>
                    {tr("显示更多")}
                  </Button>
                )}
              </div>
              <div className="border-t border-line pt-3 flex items-center gap-3 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={disabled || visible.length > 500}
                    checked={allVisible}
                    onChange={() => {
                      select(new Set(allVisible ? [] : visible.map((r) => r.id)));
                      setNotice('');
                    }}
                  />
                  {visible.length > 500 ? tr("最多选 500 项") : tr("全选已显示项")}
                </label>
                <span className="mr-auto text-ink-muted">
                  {tr("已选 ")}{selected.length}{tr(" 项 · ")}{fileSize(selected.reduce((n, r) => n + r.size, 0))}
                </span>
                <Button variant="danger" disabled={disabled || !selected.length} onClick={clean}>
                  <Trash2 size={14} />
                  {tr("移至{0}", tr(trash))}
                </Button>
              </div>
            </>
          ) : (
            <div className="text-ink-muted text-center py-6 bg-canvas rounded-xl mt-3">{tr("没有符合条件的文件")}</div>
          )}
        </>
      )}
      {notice && (
        <div className="text-xs text-ink-secondary mt-3" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}
