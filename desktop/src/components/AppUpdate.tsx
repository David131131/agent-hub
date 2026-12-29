import { tr, language } from '../i18n/index.js';
import { isWindows } from '../shared/platform';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpCircle, CheckCircle2, Download, ExternalLink, Loader2, RefreshCw, RotateCw, X } from 'lucide-react';
import { version } from '../../package.json';
import type { UpdateAction, UpdateState } from '../shared/updates';
import { HubLogo } from './ui/Icons';
import { Button } from './ui/Button';

const pref = 'hub.autoCheckUpdates';
const interval = 6 * 60 * 60 * 1000;
const mb = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MB';

export function AppUpdate({ blocker }: { blocker: string }) {
  const api = window.agentHub;
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [automatic, setAutomatic] = useState(() => localStorage.getItem(pref) !== 'off');
  const [state, setState] = useState<UpdateState>({ phase: 'idle', current: version });
  const [error, setError] = useState('');
  const { phase, current, latest, size, received, checkedAt, notes, manual } = state;
  const busy = phase === 'checking' || phase === 'verifying' || phase === 'installing';
  const progress = phase === 'downloading' ? Math.floor((100 * (received || 0)) / (size || 1)) : 0;
  const act = (action: UpdateAction) => {
    setError('');
    void api?.appUpdate?.(action).catch(() => setError(action === 'useBeta' || action === 'useStable'
      ? tr("无法保存更新渠道，请检查本机存储权限。") : tr("无法连接更新服务，请稍后再试。")));
  };
  useEffect(() => {
    if (!api?.appUpdate) return;
    let alive = true;
    let changed = false;
    const off = api.onUpdateState?.((update) => {
      if (!alive) return;
      changed = true;
      setState(update);
    });
    void api
      .appUpdate('status')
      .then((start) => {
        if (!alive || changed) return;
        setState(start);
        if (start.rollback) setOpen(true);
      })
      .catch(() => {
        if (alive) setError(tr("暂时无法读取版本信息。"));
      });
    return () => {
      alive = false;
      off?.();
    };
  }, [api]);
  useEffect(() => {
    if (!automatic || !api?.appUpdate) return;
    let alive = true;
    const check = async () => {
      const latest = await api.appUpdate!('status').catch(() => null);
      if (
        alive &&
        latest &&
        ['idle', 'current', 'failed', 'available'].includes(latest.phase) &&
        (latest.phase === 'idle' || Date.now() - (latest.checkedAt ?? Date.now()) >= interval)
      ) {
        void api.appUpdate!('check').catch(() => {});
      }
    };
    const timer = window.setTimeout(() => void check(), 4000);
    const repeat = window.setInterval(() => void check(), interval + 10000);
    return () => {
      alive = false;
      clearTimeout(timer);
      clearInterval(repeat);
    };
  }, [automatic, api]);
  useLayoutEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, [open]);
  if (!api?.appUpdate) return <span className="px-2 text-[11px] font-mono text-ink-muted">v{version}</span>;
  const actionable = phase === 'available' || phase === 'ready';
  const badge =
    phase === 'available'
      ? tr("有更新")
      : phase === 'ready'
        ? tr("待安装")
        : phase === 'downloading'
          ? progress + '%'
          : phase === 'verifying'
            ? tr("校验中")
            : phase === 'installing' ? tr("安装中") : null;
  const title = {
    idle: tr("检查软件更新"),
    current: current === latest ? tr("已是最新版本") : tr("当前版本高于公开版 v") + latest,
    checking: tr("正在检查更新…"),
    available: tr("发现新版 v") + latest,
    downloading: tr("正在下载 v") + latest,
    verifying: tr("正在校验安装包…"),
    ready: 'v' + latest + tr(" 已准备好"),
    installing: tr("正在安装并重启…"),
    failed: tr("更新未完成"),
  }[phase];
  return (
    <>
      <button
        type="button"
        title={badge ? title : 'Agent Hub v' + current + tr(" · 检查更新")}
        aria-label={tr("软件更新，当前版本 v") + current + (badge ? '，' + title : '')}
        className={
          'app-no-drag cursor-pointer inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-[11px] font-medium transition-colors ' +
          (badge ? 'text-ink bg-surface hover:bg-hover' : 'text-ink-muted hover:bg-hover hover:text-ink')
        }
        onClick={() => {
          setOpen(true);
          if (phase === 'idle') act('check');
        }}
      >
        {badge ? (
          <>
            <ArrowUpCircle size={14} aria-hidden="true" />
            {badge}
            {actionable && <span aria-hidden="true" className="size-1.5 rounded-full bg-red-500" />}
          </>
        ) : (
          <span className="font-mono">v{current}</span>
        )}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            aria-labelledby="updateTitle"
            className="app-no-drag fixed m-auto p-0 w-[448px] max-h-[90vh] overflow-y-auto rounded-2xl bg-surface text-ink border border-line shadow-2xl backdrop:bg-black/30 backdrop:backdrop-blur-sm"
            onKeyDown={(e) => e.stopPropagation()}
            onCancel={(e) => {
              e.preventDefault();
              if (phase !== 'installing') setOpen(false);
            }}
          >
            <header className="flex items-center justify-between pl-5 pr-3 py-3 border-b border-line">
              <h2 id="updateTitle" className="text-sm font-semibold">
                {tr("软件更新")}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                aria-label={tr("关闭软件更新")}
                disabled={phase === 'installing'}
                onClick={() => setOpen(false)}
              >
                <X size={16} />
              </Button>
            </header>
            <div className="p-5 text-[13px] space-y-4">
              <div className="flex items-center gap-3.5">
                <div className="rounded-xl p-2.5 border border-line bg-canvas">
                  <HubLogo className="h-9 w-9" />
                </div>
                <div className="flex-1 min-w-0">
                  <div role="status" className="text-[16px] font-semibold flex items-center gap-2">
                    {busy ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : phase === 'current' ? (
                      <CheckCircle2 size={17} className="text-ok" />
                    ) : null}
                    {title}
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    Agent Hub v{current}
                    {size ? ' · ' + mb(size) : isWindows ? ' · Windows' : ' · macOS'}
                  </p>
                </div>
              </div>
              {phase === 'downloading' && (
                <div>
                  <progress
                    className="w-full h-1.5 accent-current"
                    value={progress}
                    max={100}
                    aria-label={tr("更新下载进度")}
                  />
                  <div className="flex justify-between mt-1 text-xs text-ink-secondary tabular-nums">
                    <span>
                      {mb(received || 0)} / {mb(size || 0)}
                    </span>
                    {progress}%
                  </div>
                </div>
              )}
              {notes && (
                <div className="max-h-40 overflow-auto bg-canvas rounded-xl border border-line p-3.5 text-xs leading-relaxed whitespace-pre-wrap break-words select-text text-ink-secondary">
                  {notes}
                </div>
              )}
              {(error || state.error) && (
                <div role="alert" className="text-err bg-err-soft rounded-lg p-3">
                  {error || (state.error?.match(/^GitHub .+\(HTTP \d{3}\)/)
                    ? tr("GitHub 请求失败 (HTTP {0})。", state.error.match(/HTTP (\d{3})/)?.[1]) : tr(state.error ?? ''))}
                </div>
              )}
              {phase === 'ready' && (
                <p className="text-xs text-ink-secondary">
                  {blocker || (isWindows ? tr("安装包摘要和版本已核对。安装后会重新打开 Agent Hub。")
                    : tr("已验证 SHA-256 和应用签名。安装后会重新打开 Agent Hub。"))}
                </p>
              )}
              {manual && <p className="text-xs text-ink-secondary">{tr(manual)}</p>}
              <details data-install-help="" className="text-xs text-ink-secondary leading-5">
                <summary className="cursor-pointer text-ink font-medium">{tr("安装、更新与卸载")}</summary>
                <div className="mt-2 grid gap-2 select-text">
                  <p>{isWindows
                    ? tr("使用当前用户安装程序。便携版请将整个 ZIP 解压到独立的本地文件夹，不要把项目保存在应用目录内。")
                    : tr("将 Agent Hub 拖入「应用程序」，推出安装磁盘，然后从「应用程序」启动。")}</p>
                  <p>{tr("升级前保存编辑并结束运行中的任务。若更新中断，请退出应用并从发布页下载完整安装包。")}</p>
                  <p>{isWindows
                    ? tr("卸载前先关闭登录启动并退出。在 Windows 设置的「应用」中卸载。便携版请先移出个人文件，再移除应用目录。")
                    : tr("卸载前先关闭登录启动并退出。将「应用程序」中的 Agent Hub 移至废纸篓，另行移除桌面快捷方式。")}</p>
                  <p>{tr("卸载会保留独立项目、对话、设置和服务商登录。如需移交这台电脑，请先注销各服务。")}</p>
                </div>
              </details>
              <div className="pt-3 border-t border-line flex flex-col gap-2">
                <label className="flex items-center justify-between gap-3 text-[13px]">
                  {tr("更新渠道")}
                  <select data-update-channel="" className="bg-canvas border border-line rounded-lg px-2 py-1.5 text-xs"
                    value={state.channel ?? 'stable'} disabled={['downloading','verifying','installing'].includes(phase)}
                    onChange={e=>act(e.currentTarget.value === 'beta' ? 'useBeta' : 'useStable')}>
                    <option value="stable">{tr("正式版（Stable）")}</option>
                    <option value="beta">{tr("测试版（Beta）")}</option>
                  </select>
                </label>
                <p className="text-xs text-ink-muted leading-5">
                  {state.channel === 'beta'
                    ? tr("接收 Beta、RC 和正式版。测试版可能不稳定，切回正式渠道不会降级。")
                    : tr("仅接收正式版。切换渠道不会自动安装或降级。")}
                  {phase === 'ready' && tr("切换渠道会移除已下载的安装包。")}
                </p>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-current"
                    checked={automatic}
                    onChange={(e) => {
                      setAutomatic(e.target.checked);
                      localStorage.setItem(pref, e.target.checked ? 'on' : 'off');
                    }}
                  />
                  {tr("自动检查更新")}
                </label>
                <span className="text-xs text-ink-muted">
                  {checkedAt
                    ? tr("上次检查 ") + new Date(checkedAt).toLocaleString(language(), { hour12: false }) + ' · '
                    : ''}
                  {tr("仅在确认后下载和安装")}
                </span>
              </div>
            </div>
            <footer className="flex items-center justify-between gap-2 px-4 py-3 border-t border-line bg-canvas">
              <Button size="sm" variant="ghost" disabled={phase === 'installing'} onClick={() => act('releases')}>
                <ExternalLink size={13} />
                {tr("GitHub 发布页")}
              </Button>
              {phase === 'ready' && (
                <Button variant="ghost" size="sm" onClick={() => act('cancel')}>
                  {tr("移除下载")}
                </Button>
              )}
              {phase === 'downloading' ? (
                <Button onClick={() => act('cancel')}>{tr("取消下载")}</Button>
              ) : phase === 'available' && !manual ? (
                <Button variant="primary" onClick={() => act('download')}>
                  <Download size={14} />
                  {tr("下载更新")}
                </Button>
              ) : phase === 'ready' ? (
                <Button variant="primary" disabled={!!blocker} onClick={() => act('install')}>
                  <RotateCw size={14} />
                  {tr("安装并重启")}
                </Button>
              ) : (
                <Button variant="primary" disabled={busy} onClick={() => act('check')}>
                  <RefreshCw size={13} />
                  {phase === 'failed' ? tr("重新检查") : tr("检查更新")}
                </Button>
              )}
            </footer>
          </dialog>,
          document.body,
        )}
    </>
  );
}
