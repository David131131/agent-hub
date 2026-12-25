import { tr, language } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import type { HubClient, SnapshotSummary } from '../shared/client';
import { fileSize } from '../shared/storage';
import { Button } from './ui/Button';

interface Props {
  dir: string;
  client: HubClient;
  disabled: boolean;
  setSaving: (saving: boolean) => void;
}

export function ArtifactStorage({ dir, client, disabled, setSaving }: Props) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<SnapshotSummary[]>();
  const [error, setError] = useState('');
  const [version, reload] = useState(0);
  useEffect(() => {
    if (!open || !client.artifactSnapshots) return;
    let live = true;
    setRows(undefined);
    setError('');
    client.artifactSnapshots(dir).then(
      (result) => {
        if (live) setRows(result);
      },
      (err) => {
        if (live) setError(String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [client, dir, open, version]);

  async function manage(row: SnapshotSummary, action: 'pin' | 'unpin' | 'clear') {
    if (disabled || !client.manageSnapshot) return;
    setSaving(true);
    setError('');
    try {
      await client.manageSnapshot(dir, row.runId, action);
      reload((n) => n + 1);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  if (!client.artifactSnapshots || !client.manageSnapshot) return null;
  return (
    <details className="mt-4 text-xs" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium py-1">
        {tr("交付成果快照")}{rows ? ' · ' + rows.length + tr(" 次交付") : ''}
      </summary>
      <p className="leading-5 text-ink-muted my-2">
        {tr("单独保留最近 20 次未固定的交付。固定后不会自动移除。重复内容只计入最近一次引用的快照。移除快照会影响历史预览，不影响项目和撤销备份。")}
      </p>
      {error && (
        <p role="alert" className="text-err wrap-anywhere">
          {error}
        </p>
      )}
      {!rows && !error && <p role="status">{tr("正在读取快照…")}</p>}
      {rows?.length === 0 && <p className="text-ink-muted">{tr("暂无交付快照。")}</p>}
      <div className="max-h-[28vh] overflow-y-auto divide-y divide-line">
        {rows?.map((row) => (
          <div key={row.runId} className="flex flex-wrap items-center gap-2 py-2" title={row.runId}>
            <div className="mr-auto">
              <div>{new Date(row.created).toLocaleString(language())}</div>
              <div className="text-ink-muted">
                {row.count}{tr(" 份文件 · ")}{fileSize(row.size)}
              </div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => void manage(row, row.pinned ? 'unpin' : 'pin')}
            >
              {row.pinned ? tr("取消固定") : tr("固定")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || row.pinned}
              onClick={() => void manage(row, 'clear')}
            >
              {tr("移除")}
            </Button>
          </div>
        ))}
      </div>
    </details>
  );
}
