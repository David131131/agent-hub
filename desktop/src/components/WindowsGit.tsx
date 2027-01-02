import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { Button } from './ui/Button';
import { isWindows } from '../shared/platform';

export function WindowsGit({ onStatus, onRecheck }: { onStatus?: (available: boolean) => void; onRecheck?:()=>void }) {
  const [available, setAvailable] = useState<boolean>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const git = isWindows && window.agentHub?.windowsGit;
  useEffect(() => {
    if (!git) return;
    let live = true;
    const refresh = () => {
      void git('status')
        .then((result) => {
          if (!live) return;
          setAvailable(result.available);
          onStatus?.(result.available);
        })
        .catch(() => {
          if (live) setMessage(tr("无法检查 Git，请稍后重试。"));
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [git, onStatus]);

  if (!git || available || (available === undefined && !message)) return null;
  const act = async (action: 'status' | 'install') => {
    setBusy(true);
    try {
      const status = await git(action);
      setAvailable(status.available);
      onStatus?.(status.available);
      if (action === 'status' || status.available) onRecheck?.();
      setMessage(status.message ?? tr("仍未检测到 Git，请完成安装后重试。"));
    } catch {
      setMessage(tr("无法操作，请安装 Git for Windows 后重试。"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-wrap items-center gap-2 rounded-xl bg-hover p-3 text-[12px] text-ink-secondary">
      <GitBranch size={16} />
      <div className="flex-1 min-w-[170px]">
        <b className="text-ink">{tr("Git for Windows 未安装")}</b>
        <p className="mt-1">{message || tr("安装后可隔离并行任务和审阅改动。也可以稍后在账号页安装。")}</p>
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void act('status')}>
        {tr("重新检测")}
      </Button>
      <Button type="button" size="sm" disabled={busy} onClick={() => void act('install')}>
        {tr("安装 Git")}
      </Button>
    </section>
  );
}
