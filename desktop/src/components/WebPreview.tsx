import { useTransferBoundary } from './inspection/useTransferBoundary';
import { tr } from '../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Columns2,
  Loader2,
  MessageSquarePlus,
  Monitor,
  Play,
  RotateCw,
  Shield,
  Smartphone,
  Square,
  Tablet,
  Terminal,
} from 'lucide-react';
import type { DeliverablesProps } from '../shared/artifacts';
import type { CheckClient } from '../shared/checks';
import { CheckButton, ChecksPanel, supportsChecks } from './checks';
import { Button } from './ui/Button';
import type { DevPageStatus, DevPreview, DevPreviewClient, PreviewSource } from '../shared/previews';

type Props = {
  source: PreviewSource;
  name: string;
  electron: boolean;
  dev?: DevPreview;
  close: () => void;
  onFeedback?: DeliverablesProps['onFeedback'];
  allowChecks?: boolean;
  screenshotTarget?:string;
  onAttach?: (file: File, stillCurrent: () => boolean) => void | Promise<void>;
  onPin: (file: Blob, name: string) => void;
};

const sizes = [
  { get name() { return tr("桌面"); }, width: undefined, icon: Monitor },
  { get name() { return tr("平板"); }, width: 768, icon: Tablet },
  { get name() { return tr("手机"); }, width: 390, icon: Smartphone },
] as const;

const message = (e: unknown) =>
  String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function WebPreview({ source, name, dev, electron, close, onAttach, screenshotTarget, onPin, onFeedback, allowChecks = true }: Props) {
  const api = window.agentHub! as NonNullable<typeof window.agentHub> & DevPreviewClient & CheckClient;
  const { dir, runId } = source;
  const area = useRef<HTMLDivElement>(null);
  const quit = useRef(close);
  quit.current = close;
  const [attempt, setAttempt] = useState(0);
  const [interactive, setInteractive] = useState(false);
  const [device, setDevice] = useState(0);
  const [ready, setReady] = useState('');
  const [status, setStatus] = useState<DevPageStatus>();
  const [logs, setLogs] = useState(false);
  const logVisible = useRef(false);
  useEffect(() => {
    logVisible.current = logs;
  }, [logs]);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [compact, setCompact] = useState(false);
  const [width, setWidth] = useState(0);
  const [checks, setChecks] = useState(false);
  const canCheck = !!ready && allowChecks && supportsChecks(api);
  const checking = canCheck && checks && (!!dev || interactive);
  const waiting = dev && !attempt;
  const busy = !waiting && !ready && !error;
  // A capture belongs to the exact mounted page and viewport. Even switching
  // back to the original device must not admit a late screenshot.
  const committed=useTransferBoundary();
  const generation = useRef(0);
  const inFlight = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => {
    generation.current++;
    return () => { generation.current++; };
  }, [dir, runId, name, ready, device, attempt, interactive, checking, screenshotTarget, width, logs]);

  useEffect(() => {
    setReady('');
    setChecks(false);
    setSaved(false);
    setError('');
    setSaveError('');
    setStatus(undefined);
    if (dev && !attempt) return;
    const el = area.current!;
    const token = crypto.randomUUID();
    let live = true,
      failed = false;
    const bounds = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      setWidth(Math.round(width));
      setCompact((el.parentElement?.clientWidth ?? width) < 680);
      return { x, y, width, height };
    };
    const showError = (e: unknown) => {
      if (!live) return;
      failed = true;
      setReady('');
      setError(message(e));
    };
    const refresh = async () => {
      if (!dev || !api.devPageStatus || !live) return;
      try {
        const next = await api.devPageStatus(token);
        if (live) {
          setStatus(next);
          if (!failed && next.error) showError(next.error);
        }
      } catch (e) {
        if (!failed) showError(e);
      }
    };
    const off = api.onPageExit!((key, err) => {
      if (!live || key !== token) return;
      if (!err) return quit.current();
      showError(err);
      void refresh();
    });
    const request = { token, dir, runId, bounds: bounds() };
    const opening = dev ? api.startDevPage!(request) : api.openPage!({ ...request, name, interactive });
    void opening
      .then(() => {
        if (live && !failed) setReady(token);
        void refresh();
      })
      .catch((e) => {
        showError(e);
        void refresh();
      });
    const timer = dev
      ? window.setInterval(() => {
          if (!failed && logVisible.current) void refresh();
        }, 1000)
      : undefined;
    const size = () => {
      if (live && el.clientWidth && el.clientHeight) void api.resizePage!(token, bounds()).catch(showError);
    };
    const observer = new ResizeObserver(size);
    observer.observe(el);
    if (el.parentElement) observer.observe(el.parentElement);
    window.addEventListener('resize', size);
    return () => {
      live = false;
      window.clearInterval(timer);
      off();
      observer.disconnect();
      window.removeEventListener('resize', size);
      void api.closePage!(token).catch(() => {});
    };
  }, [api, name, dir, runId, dev, attempt, interactive]);

  const capture = async (action: 'save' | 'attach' | 'pin') => {
    if (!ready || capturing || inFlight.current) return;
    const request = inFlight.current = Symbol();
    const page = generation.current;
    const current = () => generation.current === page && inFlight.current === request;
    setCapturing(true);
    setSaveError('');
    try {
      if (action === 'save') {
        const saved = await api.savePage!(ready);
        if (current()) setSaved(saved);
      } else {
        const bytes = await api.capturePage!(ready);
        await committed();
        if (!current()) return;
        const file = new File([new Uint8Array(bytes)], 'Agent-Hub-' + Date.now() + '.png', { type: 'image/png' });
        if (action === 'pin') onPin(file, name + ' · ' + sizes[device].name);
        else if (onAttach) {
          await onAttach(file, current);
          if (current()) quit.current();
        }
      }
    } catch (e) {
      if (current()) setSaveError(message(e));
    } finally {
      if (inFlight.current === request) {
        inFlight.current = undefined;
        setCapturing(false);
      }
    }
  };
  const canStart = !!dev && !dev.unavailable && !!api.startDevPage;
  return (
    <>
      <div className="flex items-center flex-wrap gap-1.5 px-3 py-2 border-b border-line">
        <div className="flex gap-0.5 bg-hover rounded-lg p-0.5">
          {sizes.map(({ name: label, icon: Icon }, i) => (
            <button
              key={label}
              aria-label={label}
              aria-pressed={device === i}
              title={label}
              className={
                'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer ' +
                (device === i ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted')
              }
              disabled={checking}
              onClick={() => setDevice(i)}
            >
              <Icon size={14} />
              {!compact && <span>{label}</span>}
            </button>
          ))}
        </div>
        {ready && !compact && <span className="text-ink-muted text-[11px] tabular-nums">{width} px</span>}
        <div className="flex-1" />
        {checking ? <span className="text-ink-secondary">{tr("验收当前页面")}</span> : dev ? (
          attempt > 0 && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setAttempt((a) => a + 1)} disabled={!!busy}>
                <RotateCw size={13} />
                {tr("重启")}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setAttempt(0);
                  setLogs(false);
                }}
              >
                <Square size={12} />
                {tr("停止")}
              </Button>
            </>
          )
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={interactive}
            onClick={() => setInteractive(!interactive)}
            title={tr("仅在信任本地页面时运行它的 JavaScript。无需启动项目进程。")}
          >
            {interactive ? <Shield size={14} /> : <Play size={14} />}
            {interactive ? tr("关闭交互") : tr("开启交互")}
          </Button>
        )}
        {ready && !checking && (
          <>
            {canCheck && <CheckButton disabled={capturing || (!dev && !interactive)}
              title={!dev && !interactive ? tr("请先开启交互，再验收当前网页。") : undefined}
              onClick={() => { setLogs(false); setChecks(true); }}/>}
            <Button
              size="sm"
              variant="ghost"
              disabled={capturing}
              title={tr("保存预览截图")}
              onClick={() => void capture('save')}
            >
              {saved ? <Check size={14} /> : <Camera size={14} />}
              {saved ? tr("已保存") : tr("截图")}
            </Button>
            {api.capturePage && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={capturing}
                  onClick={() => void capture('pin')}
                  title={tr("固定当前画面，与之后的页面并排查看")}
                >
                  <Columns2 size={14} />
                  {tr("对比")}
                </Button>
                {onAttach && (
                  <Button
                    size="sm"
                    disabled={capturing}
                    title={screenshotTarget || tr("截图附到当前对话草稿，不自动发送")}
                    onClick={() => void capture('attach')}
                  >
                    <MessageSquarePlus size={14} />
                    {tr("附到聊天")}
                  </Button>
                )}
                {onAttach && screenshotTarget && <span className="max-w-full truncate text-ink-secondary text-[11px]" title={screenshotTarget}>
                  {screenshotTarget}
                </span>}
              </>
            )}
          </>
        )}
      </div>
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
      <div className="flex flex-1 min-h-0 min-w-0 px-3 pt-3 bg-hover">
        <div
          ref={area}
          data-preview-viewport=""
          className={
            'mx-auto w-full min-h-0 overflow-auto rounded-lg ' +
            (ready ? 'bg-white shadow-sm' : 'grid place-items-center')
          }
          style={{ maxWidth: sizes[device].width }}
        >
          {error ? (
            <div role="alert" className="max-w-lg text-center px-5 py-4 break-words">
              <p className="text-err">{error}</p>
              {dev && !!status?.logs.length && (
                <Button className="mt-3" size="sm" onClick={() => setLogs(true)}>
                  {tr("查看启动日志")}
                </Button>
              )}
            </div>
          ) : waiting ? (
            <section className="m-4 max-w-md rounded-xl border border-line bg-surface p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Terminal size={17} />
                {dev.framework}{tr(" 开发预览")}
              </div>
              <p className="text-ink-secondary mt-3 leading-relaxed">
                {dev.unavailable || tr("启动本地 Vite 服务后，保存代码即可查看更新。关闭预览或切换文件会停止服务。")}
              </p>
              {canStart && (
                <>
                  <code className="select-text block px-3 py-2.5 mt-4 bg-hover rounded-lg break-all text-[11px]">
                    {dev.command}
                  </code>
                  <p className="text-ink-muted mt-3 text-[11px]">{tr("将执行项目配置和插件。只启动你信任的项目。")}</p>
                  <Button className="mt-4" variant="primary" onClick={() => setAttempt(1)}>
                    <Play size={14} />
                    {tr("启动开发预览")}
                  </Button>
                </>
              )}
            </section>
          ) : busy ? (
            <div className="flex gap-2 items-center text-ink-muted">
              <Loader2 size={18} className="animate-spin" />
              {dev ? tr("等待确认或服务启动…") : tr("正在打开…")}
            </div>
          ) : null}
        </div>
      </div>
      {checking && <ChecksPanel key={ready} source={{ dir, runId }} token={ready} client={api}
        close={() => setChecks(false)} onFeedback={onFeedback && (async draft => {
          await onFeedback(draft);
          quit.current();
        })}/>}
      </div>
      <div className="bg-hover py-2 px-4 text-[11.5px] text-ink-secondary flex items-center gap-2">
        <Shield size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={saveError || status?.command}>
          {saveError ||
            (dev
              ? ready
                ? tr("本机服务运行中 · 保存代码后自动更新")
                : tr("不自动安装依赖 · 启动前需要确认")
              : (interactive ? tr("已运行本地页面脚本，外部请求已限制。") : tr("静态预览 · 信任页面后，开启交互即可验收。")) +
                (electron ? tr(" 仅显示 Electron 界面，未接入主进程和数据库。") : tr(" 需要服务端的功能可能不可用。")))}
        </span>
        {dev && !waiting && !checking && (
          <Button size="sm" variant="ghost" aria-expanded={logs} onClick={() => setLogs(!logs)}>
            <Terminal size={13} />
            {tr("服务日志")}
          </Button>
        )}
      </div>
      {dev && !waiting && !checking && logs && (
        <pre
          role="log"
          aria-label={tr("开发服务日志")}
          className="bg-canvas border-t border-line h-28 max-h-[24%] shrink-0 select-text overflow-auto px-4 py-2 text-[11px] whitespace-pre-wrap break-all"
        >
          {[status?.command, ...(status?.logs ?? [])].filter(Boolean).join('\n') || tr("等待服务输出…")}
        </pre>
      )}
    </>
  );
}
