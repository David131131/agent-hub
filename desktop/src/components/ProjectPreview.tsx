import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AppWindow,
  Box,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Film,
  Image,
  Loader2,
  Monitor,
  Music,
  Play,
  RefreshCw,
  Search,
  Shield,
  Smartphone,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { previewType, type PreviewIndex, type PreviewSource } from '../shared/previews';
import type { Asset } from '../../../src/core/mediaTypes';
import { Button } from './ui/Button';
import { RichText } from './ui/RichText';
import { fileSize } from './MediaControls';
import { ModelPreview } from './ModelPreview';

type Item = { key: string; name: string; type: string; size: number; asset?: Asset };
type Props = {
  dir: string;
  title: string;
  cid: string;
  artifacts: Asset[];
  pendingId?: string;
  first?: string;
  close: () => void;
};
const shortError = (e: unknown) =>
  String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const iconFor = (type: string) =>
  type === 'text/html'
    ? AppWindow
    : type.startsWith('image/')
      ? Image
      : type.startsWith('video/')
        ? Film
        : type.startsWith('audio/')
          ? Music
          : type === 'model/obj'
            ? Box
            : FileText;

function Page({
  source,
  name,
  electron,
  close,
}: {
  source: PreviewSource;
  name: string;
  electron: boolean;
  close: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [ready, setReady] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const quit = useRef(close);
  quit.current = close;
  const { dir, runId } = source;
  useEffect(() => {
    const api = window.agentHub!;
    const token = crypto.randomUUID();
    const el = area.current!;
    let live = true;
    const bounds = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    setError('');
    setReady('');
    setSaved(false);
    setSaveError('');
    const off = api.onPageExit!((key, err) => {
      if (key !== token) return;
      if (err) {
        setError(err);
        setReady('');
      } else quit.current();
    });
    const fail = (e: unknown) => {
      if (live) setError(shortError(e));
    };
    void api.openPage!({ token, dir, runId, name, interactive, bounds: bounds() })
      .then(() => {
        if (live) setReady(token);
      })
      .catch(fail);
    const size = () => {
      if (live && el.clientWidth && el.clientHeight) void api.resizePage!(token, bounds()).catch(fail);
    };
    const observer = new ResizeObserver(size);
    observer.observe(el);
    window.addEventListener('resize', size);
    return () => {
      live = false;
      off();
      observer.disconnect();
      window.removeEventListener('resize', size);
      void api.closePage!(token).catch(() => {});
    };
  }, [name, dir, runId, interactive]);
  const save = async () => {
    try {
      setSaveError('');
      setSaved(await window.agentHub!.savePage!(ready));
    } catch (e) {
      setSaveError(shortError(e));
    }
  };
  return (
    <>
      <div className="flex items-center gap-2 flex-wrap py-2.5 px-4 bg-surface border-b border-line">
        <div className="flex gap-1 bg-hover rounded-lg p-0.5">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              aria-pressed={mobile === v}
              className={
                'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer ' +
                (mobile === v ? 'bg-surface shadow-sm text-ink' : 'text-ink-muted')
              }
              onClick={() => setMobile(v)}
            >
              {v ? <Smartphone size={14} /> : <Monitor size={14} />}
              {v ? '手机' : '桌面'}
            </button>
          ))}
        </div>
        <Button
          className="ml-auto"
          size="sm"
          onClick={() => setInteractive(!interactive)}
          title="仅在信任本地页面时运行它的 JavaScript。无需启动项目进程。"
        >
          {interactive ? <Shield size={14} /> : <Play size={14} />}
          {interactive ? '关闭交互' : '开启交互'}
        </Button>
        <Button size="sm" disabled={!ready} onClick={() => void save()}>
          {saved ? <Check size={14} /> : <Camera size={14} />}
          {saved ? '已保存' : '保存截图'}
        </Button>
      </div>
      <div className="flex flex-1 min-h-0 p-3 bg-hover">
        <div
          ref={area}
          className="mx-auto w-full min-h-0 grid place-items-center bg-white text-zinc-600 shadow-sm"
          style={{ maxWidth: mobile ? 390 : undefined }}
        >
          {error ? (
            <div role="alert" className="text-red-700 p-6 text-center">
              {error}
            </div>
          ) : !ready ? (
            <Loader2 className="animate-spin" size={20} />
          ) : null}
        </div>
      </div>
      <div className="border-t border-line py-2.5 px-4 text-ink-secondary flex items-center gap-2">
        <Shield size={14} className="shrink-0" />
        {saveError || (
          <span>
            {interactive ? '已运行本地页面脚本，外部请求已限制。' : '静态预览 · 仅对信任的页面开启交互。'}
            {electron ? ' 仅显示 Electron 界面，未接入主进程和数据库。' : ' 需要服务端的功能可能不可用。'}
          </span>
        )}
      </div>
    </>
  );
}

function Media({ item, source, cid }: { item: Item; source: PreviewSource; cid: string }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  const [scale, setScale] = useState(1);
  const [dimensions, setDimensions] = useState('');
  const { asset, type, name } = item;
  const { dir, runId } = source;
  const failed = () => setError('无法解码文件，请检查媒体格式。');
  useEffect(() => {
    const api = window.agentHub!;
    let live = true,
      local = '';
    const req = asset ? api.readAsset!(dir, cid, asset.id) : api.projectMedia!({ dir, runId }, name);
    void req
      .then((bytes) => {
        if (!live) return;
        if (type === 'model/obj' || type === 'text/markdown') setText(new TextDecoder().decode(bytes));
        else {
          local = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
          setUrl(local);
        }
      })
      .catch((e) => {
        if (live) setError(shortError(e));
      });
    return () => {
      live = false;
      if (local) URL.revokeObjectURL(local);
    };
  }, [dir, cid, asset?.id, name, type, runId]);
  const image = type.startsWith('image/');
  return (
    <>
      <div className="flex-1 min-h-0 overflow-auto bg-hover">
        {error ? (
          <div role="alert" className="p-8 text-err">
            {error}
          </div>
        ) : text !== undefined ? (
          <div className="p-6 max-w-4xl mx-auto select-text">
            {type === 'model/obj' ? <ModelPreview text={text} /> : <RichText text={text.slice(0, 48000)} />}
          </div>
        ) : !url ? (
          <div className="grid place-items-center h-full">
            <Loader2 size={18} className="animate-spin" />
          </div>
        ) : image ? (
          <div
            className="h-full flex p-3"
            style={{
              backgroundImage: 'radial-gradient(var(--border-subtle) 1px,transparent 1px)',
              backgroundSize: '16px 16px',
            }}
          >
            <img
              src={url}
              alt={name}
              className="m-auto shrink-0"
              onError={failed}
              onLoad={(e) => {
                const i = e.currentTarget;
                setDimensions(i.naturalWidth + ' × ' + i.naturalHeight);
              }}
              onClick={() => setScale(scale > 1 ? 1 : 2)}
              style={{
                width: scale * 100 + '%',
                height: scale * 100 + '%',
                maxWidth: 'none',
                objectFit: 'contain',
                cursor: scale > 1 ? 'zoom-out' : 'zoom-in',
              }}
            />
          </div>
        ) : (
          <div className="flex flex-col h-full justify-center items-center p-4 gap-4">
            {type.startsWith('audio/') ? (
              <>
                <Music size={40} className="text-ink-muted" />
                <audio controls src={url} className="w-full max-w-lg" onError={failed} />
              </>
            ) : (
              <video controls src={url} className="max-h-full w-full" onError={failed} />
            )}
          </div>
        )}
      </div>
      <div className="border-t border-line py-2.5 px-4 flex items-center gap-2">
        <span className="mr-auto text-ink-muted tabular-nums">
          {dimensions} {fileSize(item.size)}
        </span>
        {image && (
          <>
            <Button
              size="sm"
              aria-label="缩小"
              disabled={scale === 0.25}
              onClick={() => setScale(Math.max(0.25, (scale || 1) - 0.25))}
            >
              <ZoomOut size={14} />
            </Button>
            <Button size="sm" title="适应窗口" onClick={() => setScale(1)}>
              {scale !== 1 ? Math.round(scale * 100) + '%' : '适应窗口'}
            </Button>
            <Button
              size="sm"
              aria-label="放大"
              disabled={scale === 4}
              onClick={() => setScale(Math.min(4, (scale || 1) + 0.25))}
            >
              <ZoomIn size={14} />
            </Button>
          </>
        )}
        {asset && (
          <Button
            size="sm"
            onClick={() => void window.agentHub!.saveAsset!(dir, cid, asset.id).catch((e) => setError(shortError(e)))}
          >
            <Download size={14} />
            另存为
          </Button>
        )}
      </div>
    </>
  );
}

export function ProjectPreviewDialog({ dir, title, cid, artifacts, first, pendingId, close }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(!!pendingId);
  const [selected, setSelected] = useState(first);
  const [query, setQuery] = useState('');
  const [refresh, reload] = useState(0);
  const [index, setIndex] = useState<PreviewIndex>();
  const [error, setError] = useState('');
  const runId = pending ? pendingId : undefined;
  useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let live = true;
    setError('');
    setIndex(undefined);
    void window.agentHub!.projectPreviews!({ dir, runId })
      .then((data) => {
        if (live) setIndex(data);
      })
      .catch((e) => {
        if (live) setError(shortError(e));
      });
    return () => {
      live = false;
    };
  }, [dir, runId, refresh]);
  const generated: Item[] = artifacts
    .map((asset) => ({
      name: asset.name,
      size: asset.size,
      key: asset.id,
      type:
        asset.kind === 'model' ? 'model/obj' : previewType(asset.name) || asset.kind + '/' + asset.id.split('.').pop(),
      asset,
    }))
    .reverse();
  const project: Item[] = index?.entries.map((f) => ({ ...f, key: 'project/' + f.name })) ?? [];
  const items = [...generated, ...project].filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  const chosen =
    items.find((i) => i.key === selected) ??
    (!index && !error ? undefined : (items.find((i) => i.type === 'text/html') ?? items[0]));
  const pos = chosen ? items.indexOf(chosen) : -1;
  const move = (step: number) => {
    if (items.length > 1) setSelected(items[(pos + step + items.length) % items.length].key);
  };
  const groups = [
    { title: '本次对话生成', list: items.filter((i) => i.asset) },
    { title: pending && pendingId ? '候选文件' : '项目文件', list: items.filter((i) => !i.asset) },
  ];
  return createPortal(
    <dialog
      ref={modal}
      aria-label="项目预览"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        if (e.key === 'ArrowRight') move(1);
        if (e.key === 'ArrowLeft') move(-1);
      }}
      className="app-no-drag fixed m-auto p-0 w-[95vw] max-w-[1600px] h-[91vh] max-h-[1200px] overflow-hidden rounded-2xl bg-surface text-ink shadow-2xl border border-line backdrop:bg-black/30 backdrop:backdrop-blur-sm"
    >
      <div className="h-full flex flex-col text-[12px]">
        <header className="flex gap-3 items-center px-5 py-3.5 border-b border-line">
          <AppWindow size={18} />
          <h2 className="font-semibold text-[15px]">项目预览</h2>
          <span className="min-w-0 truncate mr-auto text-ink-muted">{title}</span>
          {pendingId && (
            <select
              aria-label="预览来源"
              className="bg-hover px-3 py-1.5 rounded-lg"
              value={pending ? 'pending' : 'project'}
              onChange={(e) => {
                setIndex(undefined);
                setPending(e.target.value === 'pending');
                setQuery('');
                setSelected(undefined);
              }}
            >
              <option value="pending">待审阅版本</option>
              <option value="project">当前项目</option>
            </select>
          )}
          <Button size="sm" onClick={() => reload((v) => v + 1)}>
            <RefreshCw size={14} />
            刷新
          </Button>
          <Button size="sm" variant="ghost" aria-label="关闭项目预览" onClick={close}>
            <X size={17} />
          </Button>
        </header>
        <div className="flex flex-1 min-h-0">
          <aside className="w-[23%] min-w-[204px] max-w-[320px] bg-canvas border-r border-line flex flex-col">
            <label className="flex gap-2 items-center bg-surface border border-line focus-within:border-line-strong px-2.5 m-3 rounded-lg">
              <Search size={14} className="text-ink-muted" />
              <input
                aria-label="查找预览文件"
                placeholder="搜索页面、图片和影音"
                className="min-w-0 flex-1 py-2 outline-none"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="flex-1 min-h-0 overflow-y-auto px-2 space-y-3 pb-3">
              {groups.map((g) =>
                g.list.length ? (
                  <section key={g.title}>
                    <h3 className="px-2 pb-1.5 text-[11px] font-medium text-ink-muted">
                      {g.title} · {g.list.length}
                    </h3>
                    {g.list.map((f) => {
                      const Icon = iconFor(f.type);
                      return (
                        <button
                          key={f.key}
                          aria-pressed={f === chosen}
                          title={f.name}
                          className={
                            'w-full flex gap-2.5 items-center text-left py-2 px-2.5 rounded-lg cursor-pointer ' +
                            (f === chosen ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover')
                          }
                          onClick={() => setSelected(f.key)}
                        >
                          <Icon size={15} className="shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{f.name.split('/').at(-1)}</span>
                            <span className="block truncate mt-0.5 text-[11px] text-ink-muted">
                              {f.asset?.source ??
                                (f.name.includes('/') ? f.name.slice(0, f.name.lastIndexOf('/')) : fileSize(f.size))}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </section>
                ) : null,
              )}
              {index?.limited && <p className="text-ink-muted p-2">项目较大，只列出部分文件。</p>}
              {error && (
                <p className="text-err p-2 break-all" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="py-3 px-4 border-t border-line text-ink-muted text-[11px]">本地预览 · 无需调用模型</div>
          </aside>
          {chosen ? (
            <main key={[chosen.key, refresh, runId].join(':')} className="flex-1 min-w-0 flex flex-col">
              <div className="flex gap-2 items-center px-4 py-2.5 border-b border-line">
                <span className="flex-1 font-mono text-[12px] truncate select-text" title={chosen.name}>
                  {chosen.name}
                </span>
                <span className="text-ink-muted tabular-nums">
                  {pos + 1} / {items.length}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="上一个文件"
                  disabled={items.length < 2}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft size={15} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="下一个文件"
                  disabled={items.length < 2}
                  onClick={() => move(1)}
                >
                  <ChevronRight size={15} />
                </Button>
              </div>
              {chosen.type === 'text/html' ? (
                <Page name={chosen.name} source={{ dir, runId }} electron={!!index?.electron} close={close} />
              ) : (
                <Media item={chosen} source={{ dir, runId }} cid={cid} />
              )}
            </main>
          ) : (
            <div className="flex-1 m-auto text-center p-6 text-ink-secondary">
              {error ? (
                '读取项目失败，请刷新。'
              ) : !index ? (
                '正在查找项目成果…'
              ) : query ? (
                '没有符合条件的文件'
              ) : (
                <>
                  <h3 className="mb-2 text-ink font-medium text-sm">还没有可预览的文件</h3>
                  <p>可查看本地 HTML、图片、音视频、OBJ 和 Markdown。</p>
                  <p className="mt-1">如果是 React 或 Vue 源码，请先让执行任务生成静态构建产物。</p>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
