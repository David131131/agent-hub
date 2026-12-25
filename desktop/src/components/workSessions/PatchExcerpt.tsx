import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import type { WorkClient } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { field, hint } from './GroupSurface';
import { useGroupAction } from './useGroupAction';

export function PatchExcerpt({runId,files,read,insert}:{
  runId:string; files:string[]; read:NonNullable<WorkClient['filePatch']>; insert?:(text:string)=>void;
}) {
  const [name,pick] = useState('');
  const [patch,display] = useState<{text:string;truncated:boolean}>();
  const [part,select] = useState('');
  const {pending,run,error} = useGroupAction();
  return <details>
    <summary className="cursor-pointer text-ink-secondary">{insert?tr("选取文件差异"):tr("查看文件差异")}</summary>
    <div className="mt-2 space-y-2">
      <div className="flex items-center gap-2">
        <select className={field} aria-label={tr("选择变更文件")} disabled={pending} value={name}
          onChange={e=>{pick(e.target.value);display(undefined);select('');}}>
          <option value="">{tr("仅加载手动选择的文件")}</option>
          {files.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        <Button size="sm" className="shrink-0" disabled={!name || pending} onClick={()=>void run(async()=>{
          select('');
          display(await read(runId,name));
        })}>{tr("读取差异")}</Button>
      </div>
      {error && <p role="alert" className="text-err">{error}</p>}
      {patch && <>
        <p className={hint}>{patch.truncated?tr("差异已截断。"):''}{insert?tr("请选取必要片段，移除密钥等敏感信息。"):tr("仅供本地查看。")}</p>
        <textarea className={field+' font-mono text-xs'} rows={6} aria-label={tr("文件差异原文")} readOnly value={patch.text}
          onSelect={e=>select(e.currentTarget.value.slice(e.currentTarget.selectionStart,e.currentTarget.selectionEnd))}
          onMouseUp={e=>select(e.currentTarget.value.slice(e.currentTarget.selectionStart,e.currentTarget.selectionEnd))}
          onKeyUp={e=>select(e.currentTarget.value.slice(e.currentTarget.selectionStart,e.currentTarget.selectionEnd))}/>
        {insert && <Button size="sm" disabled={!part.trim()} onClick={()=>insert(name+'\n'+part)}>{tr("加入所选差异")}</Button>}
      </>}
    </div>
  </details>;
}
