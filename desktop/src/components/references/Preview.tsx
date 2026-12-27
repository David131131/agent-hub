import { useEffect, useState } from 'react';
import { FileAudio, FileText, FileVideo, Image, LetterText } from 'lucide-react';
import { tr } from '../../i18n/index.js';
import type { ReferenceItem } from '../../shared/references.js';
import type { Request } from './ReferencePicker';
import { asFile, selectionIssue } from './model';
import { Button } from '../ui/Button';

const icons = { text: LetterText, image: Image, document: FileText, audio: FileAudio, video: FileVideo, model: FileText };

export function ReferenceIcon({ kind }: Pick<ReferenceItem,'kind'>) {
  const Icon = icons[kind];
  const color = kind === 'image' ? 'text-gemini bg-gemini-soft' : kind === 'text' ? 'text-activity bg-activity-soft' :
    kind === 'document' ? 'text-claude bg-claude-soft' : kind === 'audio' ? 'text-ok bg-ok-soft' : 'text-dsh bg-dsh-soft';
  return <span className={'shrink-0 grid place-items-center size-9 rounded-lg ' + color}>
    <Icon aria-hidden size={18} strokeWidth={1.7}/>
  </span>;
}

// This view only mounts after an explicit preview. Even HTML and Markdown
// render as plain text. Media gets a short-lived blob URL and never autoplays.
export function Preview({ item, request }: { item: ReferenceItem; request: Request }) {
  const [content, setContent] = useState<string>();
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const unsupported = item.kind === 'document' || item.kind === 'model';
  const issue = selectionIssue([item], {});
  useEffect(() => {
    if (unsupported || issue) return;
    let live = true;
    let url: string | undefined;
    request({ type: 'read', pin: item }).then(result => {
      if (!live) return;
      const file = asFile(item, result.bytes);
      if (item.kind === 'text') setContent(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes));
      else setContent(url = URL.createObjectURL(file));
    }).catch(() => { if (live) fail(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [request, item, unsupported, issue, attempt]);

  if (issue || unsupported) return <div className="flex flex-col items-center gap-3 text-ink-secondary text-center">
    <ReferenceIcon kind={item.kind}/><p>{issue || tr("此格式暂不支持预览，可加入草稿。")}</p>
  </div>;
  const onError = () => fail(true);
  if (error) return <div className="text-center space-y-2">
    <p role="alert" className="text-warn">{tr("无法预览，请检查文件或刷新素材库。")}</p>
    <Button type="button" size="sm" onClick={() => {
      setContent(undefined); fail(false); retry(n => n + 1);
    }}>{tr("重试")}</Button>
  </div>;
  if (content === undefined) return <p role="status">{tr("正在读取素材…")}</p>;
  if (item.kind === 'text') return <pre className="w-full h-full overflow-auto whitespace-pre-wrap break-all text-ink text-xs leading-relaxed select-text">{content}</pre>;
  if (item.kind === 'image') return <img alt={item.name} src={content} className="max-h-full w-full object-contain" onError={onError}/>;
  if (item.kind === 'audio') return <audio aria-label={item.name} controls preload="metadata" className="w-full min-w-0" src={content} onError={onError}/>;
  return <video aria-label={item.name} controls preload="metadata" className="w-full max-h-full rounded-lg" src={content} onError={onError}/>;
}
