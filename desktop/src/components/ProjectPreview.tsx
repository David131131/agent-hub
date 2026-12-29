import { useTransferBoundary } from './inspection/useTransferBoundary';
import { tr } from '../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AppWindow,
  Columns2,
  Terminal,
  Box,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Film,
  Image,
  Loader2,
  Music,
  PanelLeft,
  RefreshCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { previewType, type PreviewIndex, type PreviewSource } from '../shared/previews';
import type { Asset } from '../../../src/core/mediaTypes';
import { Button } from './ui/Button';
import { RichText } from './ui/RichText';
import { fileSize } from './MediaControls';
import type { DeliverablesProps } from '../shared/artifacts';
import { WebPreview } from './WebPreview';
import { ModelPreview } from './ModelPreview';

type Item = { key: string; name: string; type: string; size: number; asset?: Asset };
type Props = {
  dir: string;
  title: string;
  cid: string;
  artifacts: Asset[];
  pendingId?: string;
  expectedHead?: string;
  recipient?: string;
  candidateAttachmentsOnly?: boolean;
  first?: string;
  onFeedback?: DeliverablesProps['onFeedback'];
  onAttach?: (file: File, stillCurrent?:()=>boolean) => void | Promise<void>;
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

function Media({
  item,
  source,
  cid,
  onPin,
  toolbar,
}: {
  onPin: (file: Blob, name: string) => void;
  item: Item;
  source: PreviewSource;
  cid: string;
  toolbar: HTMLDivElement | null;
}) {
  const blob = useRef<Blob | null>(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  const [scale, setScale] = useState(1);
  const [dimensions, setDimensions] = useState('');
  const { asset, type, name } = item;
  const { dir, runId } = source;
  const failed = () => setError(tr("无法解码文件，请检查媒体格式。"));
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
          blob.current = new Blob([new Uint8Array(bytes)], { type });
          local = URL.createObjectURL(blob.current);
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
      {toolbar &&
        createPortal(
          <div className="flex items-center gap-1">
            <span className="mr-2 text-[11.5px] text-ink-muted tabular-nums">
              {dimensions} {fileSize(item.size)}
            </span>
            {image && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={tr("缩小")}
                  disabled={scale === 0.25}
                  onClick={() => setScale(Math.max(0.25, (scale || 1) - 0.25))}
                >
                  <ZoomOut size={14} />
                </Button>
                <Button size="sm" variant="ghost" title={tr("适应窗口")} onClick={() => setScale(1)}>
                  {scale !== 1 ? Math.round(scale * 100) + '%' : tr("适应窗口")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={tr("放大")}
                  disabled={scale === 4}
                  onClick={() => setScale(Math.min(4, (scale || 1) + 0.25))}
                >
                  <ZoomIn size={14} />
                </Button>
              </>
            )}
            {image && url && (
              <Button size="sm" variant="ghost" onClick={() => blob.current && onPin(blob.current, name)}>
                <Columns2 size={14} />
                {tr("对比")}
              </Button>
            )}
            {asset && (
              <Button
                size="sm"
                onClick={() =>
                  void window.agentHub!.saveAsset!(dir, cid, asset.id).catch((e) => setError(shortError(e)))
                }
              >
                <Download size={14} />
                {tr("另存为")}
              </Button>
            )}
          </div>,
          toolbar,
        )}
    </>
  );
}

export function ProjectPreviewDialog(props: Props) {
  // Switching the inspected record is a new viewing intent even when it has
  // the same path and file name. Do not carry a pinned image or selection over.
  return <ProjectPreviewContent key={JSON.stringify([props.dir, props.cid, props.pendingId, props.expectedHead, props.recipient, props.first])} {...props}/>;
}

function ProjectPreviewContent({ dir, title, cid, artifacts, first, pendingId, expectedHead, recipient, candidateAttachmentsOnly, onAttach, onFeedback, close }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [sidebar, setSidebar] = useState(true);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [pending, setPending] = useState(!!pendingId && !artifacts.some(asset=>asset.id===first));
  const [selected, setSelected] = useState(first);
  const [reference, setReference] = useState<{ url: string; name: string }>();
  useEffect(
    () => () => {
      if (reference) URL.revokeObjectURL(reference.url);
    },
    [reference],
  );
  const pin = (file: Blob, label: string) => {
    const scope=version ? tr("待审阅版本")+' · '+version : tr("当前项目");
    setReference({ url: URL.createObjectURL(file), name: scope+' · '+label });
    setSidebar(false);
  };
  const [query, setQuery] = useState('');
  const [refresh, reload] = useState(0);
  const [index, setIndex] = useState<PreviewIndex>();
  const [error, setError] = useState('');
  const runId = pending ? pendingId : undefined;
  const version = runId && (expectedHead?.slice(0, 10) || runId);
  const verify = async () => {
    if (!runId || !expectedHead) return;
    const detail = await window.agentHub!.getRunDetail(runId);
    const d = detail?.result?.delivery;
    if (!detail || detail.meta.runId !== runId || detail.meta.cwd !== dir ||
        d?.comparison?.head !== expectedHead || d.outcome !== 'pending' || d.published) {
      throw Error(tr("工作版本已变更，请重新打开对应候选。"));
    }
  };
  if (candidateAttachmentsOnly && !runId) onAttach=undefined;
  useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let live = true;
    setError('');
    setIndex(undefined);
    void (async () => {
      await verify();
      if (!live) return;
      const data = await window.agentHub!.projectPreviews!({ dir, runId });
      if (!live) return;
      await verify();
      return data;
    })()
      .then((data) => {
        if (live) setIndex(data);
      })
      .catch((e) => {
        if (live) setError(shortError(e));
      });
    return () => {
      live = false;
    };
  }, [dir, runId, refresh, expectedHead]);
  const generated: Item[] = (runId ? [] : artifacts)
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
  const dev = index?.dev;
  const dynamic = dev && !query.trim() && (selected === 'dev' || (!selected && (!dev.unavailable || !items.length)));
  const missing = !!selected && !!index && !query.trim() && (selected==='dev' ? !dev : !items.some(i=>i.key===selected));
  const chosen = dynamic || missing
    ? undefined
    : (items.find((i) => i.key === selected) ??
      (!index && !error ? undefined : (items.find((i) => i.type === 'text/html') ?? items[0])));
  const pos = chosen ? items.indexOf(chosen) : -1;
  const committed=useTransferBoundary();
  const page = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => {
    page.current = Symbol();
    return () => { page.current = undefined; };
  }, [runId, refresh, chosen?.key, dynamic]);
  const transfer = async <T,>(value:T, apply:(input:T)=>void | Promise<void>, current?:()=>boolean) => {
    const ticket = page.current;
    await verify();
    await committed();
    if (!ticket || ticket !== page.current || (current && !current())) throw Error(tr("预览已切换。"));
    await apply(value);
  };
  const attach = onAttach && ((file: File, current:()=>boolean) => {
    const ticket=page.current;
    const samePage=()=>!!ticket && ticket===page.current && current();
    return transfer(file,value=>onAttach!(value,samePage),samePage);
  });
  const screenshotTarget = candidateAttachmentsOnly
    ? (recipient ? tr("截图后核对接收会话 · {0}",recipient) : tr("截图后选择接收的工作会话"))
    : tr("截图将加入 {0} 的草稿",recipient || tr("负责人"));
  const feedback: Props['onFeedback'] = onFeedback && ((draft) => transfer(draft, onFeedback));
  const move = (step: number) => {
    if (!dynamic && items.length > 1) setSelected(items[(pos + step + items.length) % items.length].key);
  };
  const groups = [
    { title: tr("本次对话生成"), list: items.filter((i) => i.asset) },
    { title: pending && pendingId ? tr("候选文件") : tr("项目文件"), list: items.filter((i) => !i.asset) },
  ];
  return createPortal(
    <dialog
      ref={modal}
      aria-label={tr("项目预览")}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('[data-checks-panel]')) return;
        if ((e.target as HTMLElement).matches('input, select, video, audio, pre')) return;
        if (e.key === 'ArrowRight') move(1);
        if (e.key === 'ArrowLeft') move(-1);
      }}
      className="app-no-drag fixed m-auto p-0 w-[95vw] max-w-[1600px] h-[91vh] max-h-[1200px] overflow-hidden rounded-2xl bg-surface text-ink shadow-2xl border border-line backdrop:bg-black/30 backdrop:backdrop-blur-sm"
    >
      <div className="h-full flex flex-col text-[12px]">
        <header className="flex gap-1.5 items-center px-3 h-[54px] shrink-0 whitespace-nowrap border-b border-line">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={sidebar}
            title={sidebar ? tr("收起文件列表") : tr("展开文件列表")}
            aria-label={sidebar ? tr("收起文件列表") : tr("展开文件列表")}
            onClick={() => setSidebar(!sidebar)}
          >
            <PanelLeft size={16} />
          </Button>
          <h2 className="min-w-0 flex-1 truncate select-text font-medium text-[13px]" title={chosen?.name ?? title}>
            {dynamic ? dev.framework + ' · ' + title : chosen?.name.split('/').pop() || title}
          </h2>
          {pendingId && (
            <select
              aria-label={tr("预览来源")}
              className="bg-hover px-2 py-1.5 rounded-lg"
              value={pending ? 'pending' : 'project'}
              onChange={(e) => {
                setIndex(undefined);
                setPending(e.target.value === 'pending');
                setQuery('');
                setSelected(undefined);
              }}
            >
              <option value="pending">{tr("待审阅版本")} · {version || expectedHead?.slice(0,10) || pendingId}</option>
              <option value="project">{tr("当前项目")}</option>
            </select>
          )}
          {chosen && (
            <div className="flex gap-0.5 items-center">
              <Button
                size="sm"
                variant="ghost"
                aria-label={tr("上一个文件")}
                title={tr("上一个文件")}
                disabled={items.length < 2}
                onClick={() => move(-1)}
              >
                <ChevronLeft size={15} />
              </Button>
              <span className="text-ink-muted tabular-nums">
                {pos + 1} / {items.length}
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={tr("下一个文件")}
                title={tr("下一个文件")}
                disabled={items.length < 2}
                onClick={() => move(1)}
              >
                <ChevronRight size={15} />
              </Button>
            </div>
          )}
          <Button size="sm" variant="ghost" title={tr("刷新预览")} aria-label={tr("刷新预览")} onClick={() => reload((v) => v + 1)}>
            <RefreshCw size={14} />
          </Button>
          <div ref={setToolbar} className="shrink-0 empty:hidden" />
          <Button size="sm" variant="ghost" aria-label={tr("关闭项目预览")} onClick={close}>
            <X size={17} />
          </Button>
        </header>
        <div className="flex flex-1 min-h-0">
          <aside
            className={`w-[23%] min-w-[204px] max-w-[320px] bg-canvas border-r border-line flex-col ${sidebar ? 'flex' : 'hidden'}`}
          >
            <label className="flex gap-2 items-center bg-surface border border-line focus-within:border-line-strong px-2.5 m-3 rounded-lg">
              <Search size={14} className="text-ink-muted" />
              <input
                aria-label={tr("查找预览文件")}
                placeholder={tr("搜索页面、图片和影音")}
                className="min-w-0 flex-1 py-2 outline-none"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="flex-1 min-h-0 overflow-y-auto px-2 space-y-3 pb-3">
              {dev && !query.trim() && (
                <button
                  aria-pressed={!!dynamic}
                  onClick={() => setSelected('dev')}
                  className={
                    'flex items-center gap-2 px-2 py-2.5 w-full rounded-lg text-left cursor-pointer ' +
                    (dynamic ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover')
                  }
                >
                  <Terminal size={16} className="shrink-0" />
                  <span>
                    <b className="font-medium">{dev.framework}{tr(" 开发预览")}</b>
                    <span className="block mt-0.5 text-ink-muted text-[11px]">
                      {dev.unavailable ? tr("查看运行条件") : tr("本机运行 · 热更新")}
                    </span>
                  </span>
                </button>
              )}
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
              {index?.limited && <p className="text-ink-muted p-2">{tr("项目较大，只列出部分文件。")}</p>}
              {error && (
                <p className="text-err p-2 break-all" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="py-3 px-4 border-t border-line text-ink-muted text-[11px]">{tr("本地预览 · 模型分析需确认")}</div>
          </aside>
          {reference && (
            <section className="flex-1 min-w-0 flex flex-col border-r border-line" aria-label={tr("对照画面")}>
              <div className="flex items-center py-2 px-3 gap-1 truncate">
                <span className="flex-1 truncate" title={reference.name}>
                  {tr("对照 · ")}{reference.name}
                </span>
                <Button size="sm" variant="ghost" onClick={() => setReference(undefined)} aria-label={tr("结束对比")}>
                  <X size={14} />
                </Button>
              </div>
              <div className="min-h-0 flex-1 p-3 bg-hover">
                <img src={reference.url} alt={tr("对照画面")} className="w-full h-full object-contain" />
              </div>
            </section>
          )}
          {dynamic ? (
            <main key={['dev', refresh, runId].join(':')} className="flex-1 min-w-0 flex flex-col">
              <WebPreview
                dev={dev}
                name={dev.framework}
                source={{ dir, runId }}
                electron={!!index?.electron}
                onAttach={attach} screenshotTarget={screenshotTarget}
                onFeedback={feedback}
                allowChecks={!reference}
                onPin={pin}
                close={close}
              />
            </main>
          ) : chosen ? (
            <main key={[chosen.key, refresh, runId].join(':')} className="flex-1 min-w-0 flex flex-col">
              {chosen.type === 'text/html' ? (
                <WebPreview
                  onAttach={attach} screenshotTarget={screenshotTarget}
                  onFeedback={feedback}
                  allowChecks={!reference}
                  onPin={pin}
                  name={chosen.name}
                  source={{ dir, runId }}
                  electron={!!index?.electron}
                  close={close}
                />
              ) : (
                <Media onPin={pin} toolbar={toolbar} item={chosen} source={{ dir, runId }} cid={cid} />
              )}
            </main>
          ) : (
            <div className="flex-1 m-auto text-center p-6 text-ink-secondary">
              {error ? (
                tr("读取项目失败，请刷新。")
              ) : !index ? (
                tr("正在查找项目成果…")
              ) : missing ? (
                <p role="alert">{tr("原文件已不可用。请从列表重新选择，不会打开同名的其他版本。")}</p>
              ) : query ? (
                tr("没有符合条件的文件")
              ) : (
                <>
                  <h3 className="mb-2 text-ink font-medium text-sm">{tr("暂无可预览的文件")}</h3>
                  <p>{tr("可查看本地 HTML、图片、音视频、OBJ 和 Markdown。")}</p>
                  <p className="mt-1">{tr("支持从项目根目录的 package.json 识别 Vite 开发服务。")}</p>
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
