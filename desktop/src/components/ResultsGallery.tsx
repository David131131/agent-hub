import { tr } from '../i18n/index.js';
import { OpenDeliverables } from './deliverables/OpenDeliverables';
import { fileManager } from '../shared/platform';
import { createPortal } from 'react-dom';
import { Button } from './ui/Button';
import type { Delivery } from '../shared/types';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown, FileText, FolderOpen, Monitor, Smartphone, X, RefreshCw, PanelsTopLeft } from 'lucide-react';
import { previewRank, previewType, type ProjectPreview } from '../shared/previews';
import { RichText } from './ui/RichText';
import { ModelPreview } from './ModelPreview';

function staticPage(p: ProjectPreview) {
  // A template is inert while being parsed. Allow no script, navigation or ambient origin in the child.
  const template = document.createElement('template');
  template.innerHTML = p.body;
  const resources = p.resources ?? {};
  const lookup = (url: string | null) => {
    const name = (url ?? '').split(/[?#]/)[0];
    return Object.hasOwn(resources, name) ? resources[name] : '';
  };
  for (const node of template.content.querySelectorAll('link')) {
    const css = lookup(node.getAttribute('href'));
    if (!css || css.startsWith('data:')) continue;
    const style = document.createElement('style');
    style.textContent = css.replace(/<\/style/gi, '');
    node.replaceWith(style);
  }
  for (const node of template.content.querySelectorAll('*')) {
    if (
      node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      /^(script|base|link|meta|object|embed|iframe|frame|template|portal|webview|noscript|applet|source)$/i.test(
        node.localName,
      )
    ) {
      node.remove();
      continue;
    }
    const src = lookup(node.getAttribute('src'));
    for (const attr of [...node.attributes]) {
      if (
        !/^(?:class|id|style|alt|title|role|type|placeholder|value|width|height|dir|lang|disabled|checked|colspan|rowspan|data-[\w-]+)$/i.test(
          attr.name,
        )
      )
        node.removeAttribute(attr.name);
    }
    if (node.localName === 'img' && src.startsWith('data:image/')) node.setAttribute('src', src);
  }
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{pointer-events:none}img{max-width:100%}</style>` +
    template.innerHTML
  );
}

function Media({ data }: { data: ProjectPreview }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const raw = atob(data.body);
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const src = URL.createObjectURL(new Blob([bytes], { type: data.type }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [data]);
  if (!url) return null;
  return (
    <div className="grid place-items-center p-2">
      {data.type.startsWith('image/') ? (
        <img className="max-h-[45vh] object-contain" src={url} alt={tr("交付图片")} />
      ) : data.type.startsWith('audio/') ? (
        <audio controls src={url} />
      ) : (
        <video controls className="max-h-[45vh]" src={url} />
      )}
    </div>
  );
}

export function ResultContent({ data, expanded = false }: { data: ProjectPreview; expanded?: boolean }) {
  const [mobile, setMobile] = useState(false);
  const [page] = useState(() => (data.type === 'text/html' ? staticPage(data) : ''));
  if (page)
    return (
      <div className={expanded ? 'bg-hover flex flex-col h-full' : 'bg-hover'}>
        <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-ink-muted">
          <span className="flex-1">{tr("静态预览 · 脚本及外部资源已停用")}</span>
          {[false, true].map((v) => (
            <button
              key={String(v)}
              onClick={() => setMobile(v)}
              aria-pressed={mobile === v}
              aria-label={v ? tr("手机宽度") : tr("桌面宽度")}
              className={'cursor-pointer p-1 rounded ' + (mobile === v ? 'bg-surface text-ink' : '')}
            >
              {v ? <Smartphone size={14} /> : <Monitor size={14} />}
            </button>
          ))}
        </div>
        <iframe
          title={tr("网页静态预览")}
          tabIndex={-1}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={page}
          className={'block mx-auto bg-white border-0 w-full ' + (expanded ? 'flex-1 min-h-0' : 'h-[40vh]')}
          style={{ maxWidth: mobile ? 390 : '100%' }}
        />
      </div>
    );
  if (data.type === 'model/obj') return <ModelPreview text={data.body} />;
  if (!data.type.startsWith('text/')) return <Media data={data} />;
  const table = data.type === 'text/csv' || data.type === 'text/tsv';
  return (
    <div className="select-text p-4 max-h-[40vh] overflow-auto break-words">
      {data.type === 'text/markdown' ? (
        <RichText compact text={data.body.slice(0, 24000)} />
      ) : table ? (
        <table className="text-left text-xs">
          <tbody>
            {data.body
              .split(/\r?\n/)
              .slice(0, 100)
              .map((line, i) => (
                <tr key={i} className={i === 0 ? 'font-semibold bg-hover' : ''}>
                  {line
                    .split(data.type === 'text/csv' ? ',' : '\t')
                    .slice(0, 32)
                    .map((cell, j) => (
                      <td key={j} className="border border-line py-1 px-2 whitespace-nowrap">
                        {cell}
                      </td>
                    ))}
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <pre className="text-[11.5px] select-text leading-relaxed font-mono whitespace-pre-wrap">{data.body}</pre>
      )}
      {table && <p className="text-ink-muted mt-2">{tr("简表按分隔符显示前 100 行、32 列")}</p>}
      {(data.truncated || (data.type === 'text/markdown' && data.body.length > 24000)) && (
        <p className="text-warn mt-2">{tr("内容较长，仅展示开头部分。")}</p>
      )}
    </div>
  );
}

export const OpenResultPage = createContext<((name: string, pendingId?: string) => void) | undefined>(undefined);
export function ResultsGallery({
  runId,
  files,
  expanded = false,
  pending = false,
}: {
  runId: string;
  files: string[];
  expanded?: boolean;
  pending?: boolean;
}) {
  const openPage = useContext(OpenResultPage);
  const [open, setOpen] = useState(expanded);
  const list = [...new Set(files)].sort((a, b) => previewRank(a) - previewRank(b));
  const [selected, setSelected] = useState(list[0]);
  const [data, setData] = useState<ProjectPreview>();
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [version, reload] = useState(0);
  const select = (f: string) => {
    setData(undefined);
    setError('');
    setActionError('');
    setSelected(f);
    reload((n) => n + 1);
  };
  useEffect(() => {
    if (!open || !selected || !window.agentHub) return;
    let live = true;
    setData(undefined);
    setError('');
    window.agentHub
      .previewFile(runId, selected)
      .then((p) => {
        if (live) setData(p);
      })
      .catch((e) => {
        if (live)
          setError(
            String(e.message).includes('ENOENT') ? tr("文件已删除或移动。") : tr("无法预览这个文件，请在项目文件夹中查看。"),
          );
      });
    return () => {
      live = false;
    };
  }, [open, selected, runId, version]);
  if (!files.length || !window.agentHub) return null;
  return (
    <section className="rounded-xl overflow-hidden border border-line bg-surface text-xs">
      <button
        className="w-full flex gap-2 items-center px-4 py-3 hover:bg-hover cursor-pointer"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PanelsTopLeft size={16} className="text-gemini" />
        <b className="text-[13px]">{tr("成果预览")}</b>
        <span className="text-ink-muted">
          {list.length}{tr(" 个文件 · ")}{pending ? tr("候选版本") : tr("当前项目文件，可能与交付时不同")}
        </span>
        <span className="flex-1" />
        {!open &&
          list.slice(0, 2).map((f) => (
            <span key={f} className="font-mono max-w-32 truncate rounded-md bg-hover px-2 py-1">
              {f.split('/').at(-1)}
            </span>
          ))}
        <ChevronDown size={15} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <div className="flex border-t border-line min-h-36">
          <div className="w-[25%] min-w-32 max-w-52 p-1.5 bg-canvas overflow-auto max-h-[45vh] border-r border-line">
            {list.map((f) => (
              <button
                key={f}
                title={f}
                aria-pressed={selected === f}
                onClick={() => select(f)}
                className={
                  'w-full flex items-center gap-1.5 text-[11px] p-2 rounded-md cursor-pointer ' +
                  (selected === f ? 'bg-active text-ink font-semibold' : 'text-ink-secondary hover:bg-hover')
                }
              >
                <FileText size={13} className="shrink-0" />
                <span className="truncate">{f.split('/').at(-1)}</span>
              </button>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-line text-[11px]">
              <span className="truncate font-mono flex-1" title={selected}>
                {selected}
              </span>
              {openPage && data?.type === 'text/html' && (
                <button
                  className="cursor-pointer hover:text-gemini"
                  onClick={() => openPage(selected, pending ? runId : undefined)}
                >
                  {tr("打开网页")}
                </button>
              )}
              {!pending && window.agentHub.editResult && previewType(selected)?.startsWith('text/') && (
                <button
                  className="cursor-pointer hover:text-gemini"
                  onClick={() =>
                    void window.agentHub
                      ?.editResult?.(runId, selected)
                      .catch(() => setActionError(tr("无法打开文本文件，请在{0}中选择编辑器。", tr(fileManager))))
                  }
                >
                  {tr("用编辑器打开")}
                </button>
              )}
              <button
                aria-label={tr("刷新预览")}
                className="cursor-pointer hover:text-gemini"
                onClick={() => select(selected)}
              >
                <RefreshCw size={13} />
              </button>
              <button
                className="cursor-pointer hover:text-gemini flex gap-1 items-center"
                onClick={() =>
                  void window.agentHub
                    ?.revealFile(runId, selected)
                    .catch(() => setActionError(tr("无法定位，文件可能已移动。")))
                }
              >
                <FolderOpen size={14} />{tr("在{0}中显示", tr(fileManager))}
              </button>
              <button aria-label={tr("收起预览")} className="cursor-pointer hover:text-gemini" onClick={() => setOpen(false)}>
                <X size={14} />
              </button>
            </div>
            {actionError && (
              <p role="alert" className="m-3 text-err">
                {actionError}
              </p>
            )}
            {error ? (
              <p className="m-4 text-ink-muted">{error}</p>
            ) : data ? (
              <ResultContent key={selected} data={data} />
            ) : (
              <p className="m-4 text-ink-muted">{previewType(selected) ? tr("读取文件中…") : tr("正在定位文件…")}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function ViewResults({ runId, delivery }: { runId?: string; delivery?: Delivery }) {
  const open = useContext(OpenDeliverables);
  const ref = useRef<HTMLDialogElement>(null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const pending = delivery?.outcome === 'pending';
  useEffect(() => {
    if (!show || !ref.current) return;
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, [show]);
  if (!runId || !delivery || (!pending && !delivery.published) || !window.agentHub) return null;
  const files = delivery.verification.files;
  return (
    <>
      <Button
        variant={pending?'secondary':'primary'}
        size="sm"
        onClick={() => {
          setError('');
          if (open) open(runId);
          else setShow(true);
        }}
      >
        <PanelsTopLeft size={14} />
        {tr("查看成果")}
      </Button>
      {show &&
        createPortal(
          <dialog
            ref={ref}
            aria-label={tr("查看成果")}
            onKeyDown={(e) => e.stopPropagation()}
            onCancel={() => setShow(false)}
            className="app-no-drag fixed m-auto w-[90vw] max-w-[1150px] max-h-[88vh] rounded-2xl border border-line shadow-2xl text-ink bg-surface p-5 backdrop:bg-black/30 backdrop:backdrop-blur-[3px]"
          >
            <div className="flex items-center gap-3 mb-4">
              <h2 className="text-base font-semibold mr-auto">{pending ? tr("待采纳的成果") : tr("项目成果")}</h2>
              {!pending && window.agentHub.resultFolder && (
                <Button
                  size="sm"
                  onClick={() => void window.agentHub?.resultFolder?.(runId).catch((e) => setError(e.message))}
                >
                  <FolderOpen size={14} />
                  {tr("打开项目文件夹")}
                </Button>
              )}
              <Button variant="ghost" size="sm" aria-label={tr("关闭成果")} onClick={() => setShow(false)}>
                <X size={16} />
              </Button>
            </div>
            {error && (
              <p role="alert" className="text-err text-xs">
                {error}
              </p>
            )}
            {files.length ? (
              <ResultsGallery runId={runId} files={files} pending={pending} expanded />
            ) : (
              <p className="text-ink-secondary text-sm">{tr("这次没有记录到改动的文件，请查看工作总结或项目文件夹。")}</p>
            )}
          </dialog>,
          document.body,
        )}
    </>
  );
}
