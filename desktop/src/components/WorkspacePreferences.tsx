import { useEffect, useState } from 'react';
import { ChevronDown, Gauge, RotateCw } from 'lucide-react';
import { tr } from '../i18n';
import type { PerformanceCommand, PerformanceMode, WorkspaceStorage } from '../shared/scale';
import { applyWorkspacePreferences, useWorkspacePreferences } from '../workspaceMode';
import { getHubClient } from '../services';
import { Button } from './ui/Button';

const size = (bytes: number) =>
  bytes === 0
    ? '0 B'
    : bytes < 1024
      ? bytes + ' B'
      : bytes < 1048576
        ? Math.ceil(bytes / 1024) + ' KiB'
        : (bytes / 1048576).toFixed(1) + ' MiB';

export function WorkspacePreferences() {
  const command = getHubClient().performanceSettings;
  const prefs = useWorkspacePreferences();
  const [open, toggle] = useState(false);
  const [storage, stats] = useState<WorkspaceStorage>();
  const [busy, wait] = useState(false);
  const [issue, fail] = useState('');
  const [notice, say] = useState('');
  const run = async (action: PerformanceCommand) => {
    if (!command || busy) return;
    wait(true);
    fail('');
    say('');
    try {
      const result = await command(action);
      if (action.type === 'update') {
        applyWorkspacePreferences(result);
        stats((await command({ type: 'storage' })).storage);
      } else if (result.storage) {
        stats(result.storage);
        if (action.type === 'clearIndex')
          say(result.storage.bytes ? tr('部分索引仍在使用，请稍后再试。') : tr('索引已清理，下次搜索时将重新建立。'));
      }
    } catch {
      fail(tr('无法访问本机工作区存储，请检查目录权限后重试。'));
    } finally {
      wait(false);
    }
  };
  useEffect(() => {
    if (open) void run({ type: 'storage' });
  }, [open]);
  if (!command) return null;
  const modes: { mode: PerformanceMode; label: string; help: string }[] = [
    { mode: 'auto', label: tr('自动'), help: tr('按需建立索引，空闲两分钟后释放搜索内存。') },
    { mode: 'economy', label: tr('节能'), help: tr('仅保留一个索引，空闲 20 秒后释放。工位仍显示进度和互动。') },
    {
      mode: 'performance',
      label: tr('高性能'),
      help: tr('使用更大的搜索缓存，空闲五分钟后释放。保留流畅的待机动画。'),
    },
  ];
  return (
    <section data-workspace-performance="" className="surface-card rounded-2xl px-5">
      <button
        type="button"
        aria-expanded={open}
        aria-label={tr('性能与存储')}
        className="flex items-center w-full gap-3 py-4 cursor-pointer text-left"
        onClick={() => toggle((prev) => !prev)}
      >
        <Gauge size={17} className="text-ink-secondary shrink-0" />
        <span className="flex-1 text-[13px] font-semibold">{tr('性能与存储')}</span>
        <span className="text-xs text-ink-muted">{modes.find((m) => m.mode === prefs.mode)?.label}</span>
        <ChevronDown size={14} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <div className="pb-4 space-y-4 text-xs leading-5">
          <div>
            <div role="group" aria-label={tr('工作区性能')} className="flex gap-0.5 rounded-lg bg-hover p-1">
              {modes.map(({ mode, label }) => (
                <button
                  key={mode}
                  type="button"
                  data-workspace-mode={mode}
                  disabled={busy}
                  aria-pressed={prefs.mode === mode}
                  onClick={() => void run({ type: 'update', value: { ...prefs, mode } })}
                  className={
                    'flex-1 min-w-0 py-1.5 rounded-md cursor-pointer ' +
                    (prefs.mode === mode ? 'bg-surface text-ink font-semibold shadow-sm' : 'text-ink-secondary')
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-ink-muted">{modes.find((m) => m.mode === prefs.mode)?.help}</p>
          </div>
          <div className="border-t border-line pt-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                data-editor-recovery=""
                checked={prefs.recovery}
                disabled={busy}
                className="mt-1 shrink-0 accent-ink"
                onChange={(e) => void run({ type: 'update', value: { ...prefs, recovery: e.currentTarget.checked } })}
              />
              <span className="font-medium text-ink">{tr('为未保存的编辑保留本机恢复副本')}</span>
            </label>
            <p className="mt-1 text-ink-muted">
              {tr('在应用数据目录中以明文保存，最长 7 天。单份上限 512 KiB。排除已识别的敏感内容，机密项目建议关闭。')}
            </p>
            <p className="text-ink-muted">{tr('恢复时由你选择文件，保存前不会写回项目。关闭后不再生成新副本。')}</p>
            <p className="text-ink-muted">{tr('开启后，编辑器也会记住上次查看的项目文件，最多保留 7 天。')}</p>
          </div>
          <div className="border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium flex-1">{tr('搜索缓存')}</span>
              <button
                type="button"
                aria-label={tr('刷新存储用量')}
                className="cursor-pointer text-ink-secondary p-1"
                disabled={busy}
                onClick={() => void run({ type: 'storage' })}
              >
                <RotateCw size={13} />
              </button>
              <Button
                type="button"
                size="sm"
                disabled={busy || !storage}
                onClick={() => void run({ type: 'clearIndex' })}
              >
                {tr('清理索引')}
              </Button>
            </div>
            {storage && (
              <p data-storage-stats="" className="text-ink-secondary tabular-nums">
                {tr(
                  '文件名索引 {0} · 文本缓存 {1} · 恢复副本 {2}',
                  size(storage.bytes),
                  size(storage.volatileBytes),
                  size(storage.recoveryBytes),
                )}
              </p>
            )}
            <p className="text-ink-muted">{tr('仅清理可重建的搜索索引。项目、对话和恢复副本都会保留。')}</p>
            {issue && (
              <p role="alert" className="text-err mt-1">
                {issue}
              </p>
            )}
            {notice && (
              <p role="status" className="text-ink-secondary mt-1">
                {notice}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
