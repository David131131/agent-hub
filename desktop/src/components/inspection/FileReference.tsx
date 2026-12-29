import { useEffect, useState, type ComponentProps, type RefObject } from 'react';
import { tr } from '../../i18n';
import { Button } from '../ui/Button';
import { sensitiveReviewText } from '../workSessions/recovery';
import { ContinueHere } from './ContinueHere';

type Props = Omit<ComponentProps<typeof ContinueHere>, 'excerpt' | 'selection'> & {
  kind: 'diff'|'preview';
  region: RefObject<HTMLElement|null>;
};

// Restrict both ends of the selection to the file body. This never reads a
// clipboard, a preview iframe or another pane (including the current draft).
function selected(region: HTMLElement|null) {
  const selection=window.getSelection();
  if (!region || !selection || selection.rangeCount!==1 || selection.isCollapsed) return '';
  const range=selection.getRangeAt(0);
  const body=region.querySelector('[data-file-material]');
  if (!body?.contains(range.commonAncestorContainer)) return '';
  return selection.toString();
}

export function FileReference({kind,region,...props}:Props) {
  const {target,delivery}=props;
  const head=delivery?.comparison?.head;
  const enabled=target.kind==='lead' ||
    (target.kind==='work' && !target.group && !!head && target.head===head &&
      delivery?.outcome==='pending' && !delivery.published && target.runId===target.candidateId);
  const [current,mark]=useState('');
  const [excerpt,include]=useState('');
  useEffect(()=>{
    if (!enabled) return;
    const change=()=>mark(selected(region.current));
    document.addEventListener('selectionchange',change);
    return ()=>document.removeEventListener('selectionchange',change);
  },[enabled,region]);
  if (!enabled) return null;
  const tooLong=current.length>4000;
  const unsafe=!tooLong && sensitiveReviewText(current);
  const quote=()=>{
    // Re-read before attaching. A native selectionchange may still be queued.
    const text=selected(region.current);
    if (text===current && text.trim() && !tooLong && !unsafe) include(text);
  };
  return <div className="min-w-0 w-full space-y-1.5">
    {(excerpt || current.trim()) && <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-secondary">
      {excerpt && <>
        <span className="flex-1">{tr("已附选段 · {0} 字符",excerpt.length)}</span>
        <Button size="sm" variant="ghost" onClick={()=>include('')}>{tr("移除选段")}</Button>
      </>}
      {current.trim() && current!==excerpt && (tooLong || unsafe ?
        <p className="text-warn">{tooLong ? tr("请将选段缩短到 4000 字以内。") :
          tr("选段可能含有凭证或本机路径，请先移除再继续。")}</p> :
        <Button size="sm" onMouseDown={e=>e.preventDefault()} onClick={quote}>
          {excerpt ? tr("替换选段") : kind==='diff' ? tr("引用选中差异") : tr("引用预览选段")}
        </Button>)}
    </div>}
    <ContinueHere {...props} selection={kind} excerpt={excerpt}/>
  </div>;
}
