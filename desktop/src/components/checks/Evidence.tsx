import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Camera, FilePenLine, LoaderCircle, MessageSquarePlus, X } from 'lucide-react';
import type { BrowserCheck, BrowserStep, CheckClient } from '../../shared/checks';
import { failureMessage } from '../deliverables/model';
import { Button } from '../ui/Button';
import { draftText, problem, type Feedback } from './report';

export function Evidence({ check, step, client, onFeedback }: {
  check: BrowserCheck; step?: BrowserStep; client: CheckClient; onFeedback?: Feedback;
}) {
  const [open, show] = useState(false);
  const [image, setImage] = useState<{ file: File; url: string }>();
  const [readError, fail] = useState('');
  const [attach, include] = useState(false);
  const [draft, edit] = useState<'error' | 'repair'>();
  const [sending, busy] = useState(false);
  const [message, notify] = useState('');
  const lock = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (draft) editor.current?.scrollIntoView({ block: 'nearest' });
  }, [draft]);
  const id = check.id;
  // Only a matching device and theme can provide a contextual layout screenshot.
  // A functional failure need not describe the same state as the initial page.
  const context = !step?.shot && step?.device && step.scheme && ['visual', 'model'].includes(step.kind)
    ? check.steps.find(s => s.kind === 'page' && s.device === step.device && s.scheme === step.scheme && s.shot)
    : undefined;
  const shot = step?.shot ?? context?.shot;
  const repairable = step ? problem(step) : check.steps.some(problem) || check.phase === 'failed';
  useEffect(() => {
    if (!open || !shot || !client.browserCheckShot) return;
    let live = true;
    let url: string | undefined;
    fail('');
    void client.browserCheckShot(id, shot).then(bytes => {
      if (!live) return;
      if (!bytes.byteLength) throw new Error(tr("图片为空。"));
      const file = new File([new Uint8Array(bytes)], tr("网页验收.png"), { type: 'image/png' });
      url = URL.createObjectURL(file);
      setImage({ file, url });
    }).catch(e => { if (live) fail(failureMessage(e)); });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, id, shot, open]);

  function hide() {
    show(false);
    setImage(undefined);
    include(false);
    fail('');
  }
  async function append() {
    if (!onFeedback || !draft || lock.current || (attach && !image)) return;
    lock.current = true;
    busy(true);
    notify('');
    try {
      await onFeedback({ text: draftText(check, step, draft === 'repair'), ...(attach && image ? { attachment: image.file } : {}) });
      edit(undefined);
      include(false);
      notify(tr("已添加到草稿，尚未发送。"));
    } catch (e) {
      notify(failureMessage(e));
    } finally {
      lock.current = false;
      busy(false);
    }
  }
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-1.5">
      {shot && client.browserCheckShot && <Button size="sm" disabled={sending} aria-expanded={open}
        onClick={() => open ? hide() : show(true)}><Camera size={13}/>{open ? tr("收起截图") : context ? tr("查看同设备页面") : tr("查看截图")}</Button>}
      {onFeedback && !draft && <>
        <Button size="sm" variant="ghost" onClick={() => { edit('error'); notify(''); }}>
          <MessageSquarePlus size={13}/>{tr("反馈到草稿")}
        </Button>
        {repairable && <Button size="sm" onClick={() => { edit('repair'); notify(''); }}>
          <FilePenLine size={13}/>{tr("起草修复请求")}
        </Button>}
      </>}
    </div>
    {open && context && <p className="text-ink-muted text-[11px]">{tr("对应页面截图 · ")}{context.title}</p>}
    {open && (readError ? <p role="alert" className="text-warn">{tr("截图不可用。")}{readError}</p> :
      image ? <figure className="max-h-64 overflow-auto rounded-lg border border-line bg-hover">
        <img className="block w-full object-contain" src={image.url} alt={tr("验收截图 · ") + (context?.title ?? step?.title)}
          onError={() => { include(false); fail(tr("无法显示这张图片。")); }}/>
      </figure> : <LoaderCircle className="motion-safe:animate-spin" size={15} aria-label={tr("正在读取截图")}/>)}
    {draft && <div ref={editor} className="space-y-2 bg-hover border border-line rounded-lg p-2.5">
      <div className="flex justify-between items-center gap-1">
        <b className="font-medium">{draft === 'repair' ? tr("修复请求草稿") : tr("反馈草稿")}</b>
        <Button size="sm" variant="ghost" disabled={sending} aria-label={tr("取消草稿")} onClick={() => { edit(undefined); include(false); }}>
          <X size={13}/>
        </Button>
      </div>
      <pre className="text-ink-secondary max-h-28 overflow-auto whitespace-pre-wrap font-sans select-text leading-relaxed">
        {draftText(check, step, draft === 'repair')}
      </pre>
      {image && !readError && <label className="flex items-center gap-1.5 cursor-pointer">
        <input type="checkbox" checked={attach} disabled={sending} onChange={e => include(e.target.checked)}/>{tr("随草稿附带截图")}
      </label>}
      <p className="text-ink-muted text-[11px]">{tr("仅追加到对话，确认发送后才会交给成员。")}</p>
      <Button size="sm" variant="primary" disabled={sending} onClick={() => void append()}>{tr("添加到对话")}</Button>
    </div>}
    {message && <p className="text-ink-secondary" role="status">{message}</p>}
  </div>;
}
