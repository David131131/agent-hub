import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '../ui/Button';
import type { Evidence } from './groups';

export function EvidenceChip({evidence,issue,disabled,remove}:{
  evidence:Evidence; issue?:string; disabled:boolean; remove?: (file:File)=>void;
}) {
  const {file,head} = evidence;
  const [image,set] = useState('');
  useEffect(()=>{
    if (issue) return;
    const url = URL.createObjectURL(file);
    set(url);
    return ()=>URL.revokeObjectURL(url);
  },[file,issue]);
  return <div className="mb-2 flex gap-2 rounded-lg bg-hover items-center px-2 py-1.5">
    {image && !issue && <img src={image} alt={tr("本轮截图")} className="w-14 h-10 object-contain rounded shrink-0"/>}
    <div className="min-w-0 flex-1">
      <p className="truncate" title={file.name}>{file.name} · {head.slice(0,10)}</p>
      <p role="status" className={issue?'text-err':'text-ink-secondary'}>{issue || tr("仅给本会话。本轮提交后移除，取消也需重新添加。")}</p>
    </div>
    <Button variant="ghost" size="sm" disabled={!remove || disabled} onClick={()=>remove?.(file)} aria-label={tr("移除本轮截图")}>
      <X size={14}/>
    </Button>
  </div>;
}
