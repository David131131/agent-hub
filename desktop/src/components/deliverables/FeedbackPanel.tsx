import { useTransferBoundary } from '../inspection/useTransferBoundary';
import { tr } from '../../i18n/index.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { Artifact, ArtifactCollection, ArtifactFeedbackDraft, DeliverablesProps } from '../../shared/artifacts';
import { agentShortName } from '../../shared/routing';
import { Button } from '../ui/Button';
import { sources, toRef, failureMessage } from './model';
import { feedbackText } from '../../shared/feedback';
import { sameArtifact, scopedArtifacts, sameDelivery } from './highlights';
import { Panel, selectStyle } from './Panel';

export function FeedbackPanel({ item, agents, busy, error, submit, close, client, delivery, conversationId }: Pick<DeliverablesProps, 'agents'|'client'|'conversationId'> & {
  item: Artifact; busy: boolean; error: string; submit: DeliverablesProps['onFeedback']; close: () => void;
  delivery?:ArtifactCollection['delivery'];
}) {
  const [text, input] = useState('');
  const [image, attach] = useState<File>();
  const [invalid, invalidFile] = useState('');
  const [preference, choose] = useState('');
  const [attachItem, include] = useState(false);
  const [checking, wait] = useState(false);
  const [stale, fail] = useState('');
  const committed=useTransferBoundary();
  const ticket=useRef<symbol|undefined>(undefined);
  const original = item.agents?.filter(a => agents.includes(a)) ?? [];
  const agent=agents.find(a=>a===preference);
  const unavailable=!!preference && !agent;
  const draft: ArtifactFeedbackDraft = {item:toRef(item),text:text.trim(),agent,attachment:image,attachItem};
  const disabled = busy || checking;
  const canAdd=!!draft.text && !disabled && !invalid && !unavailable;
  const dismiss=()=>{ if (!busy && !ticket.current) close(); };
  const members=JSON.stringify(agents);
  useLayoutEffect(()=>{
    wait(false);
    fail('');
    return ()=>{ ticket.current=undefined; };
  },[item,conversationId,members]);
  const add = async () => {
    if (!canAdd || ticket.current) return;
    const id=ticket.current=Symbol();
    wait(true);
    fail('');
    try {
      const query={dir:item.dir,runId:item.runId,conversationId};
      const index=await client.listArtifacts?.(query);
      await committed();
      if (ticket.current!==id) return;
      if (!index || !sameDelivery(index,delivery) ||
          !scopedArtifacts(index,query).some(i=>i.availability==='available' && sameArtifact(i,item)))
        throw Error(tr("版本或检查记录已变更。请重新选择材料，原草稿未变。"));
      await submit(draft);
    } catch(e) {
      if (ticket.current===id) fail(failureMessage(e));
    } finally {
      if (ticket.current===id) {ticket.current=undefined;wait(false);}
    }
  };
  return <Panel title={tr("继续修改")} close={dismiss} busy={disabled}>
    <div className="rounded-lg bg-hover p-3 text-ink-secondary">
      <p className="break-all font-medium text-ink">{item.name}</p>
      <p className="mt-1 text-xs break-all">{[sources[item.source],item.runId,item.revision?.slice(0,12)].filter(Boolean).join(' · ')}</p>
      {item.source === 'candidate' && <p className="mt-2 text-warn text-xs">{tr("修改目标是当前项目。可先采纳候选版本，或保留候选并在当前项目修改。")}</p>}
      {['snapshot','before'].includes(item.source) && <p className="mt-2 text-warn text-xs">{tr("历史版本仅供参考，修改目标是当前项目。")}</p>}
    </div>
    <form className="space-y-2" onSubmit={e=>{e.preventDefault();void add();}}>
      <p className="text-xs text-ink-secondary">{tr("收件人是当前对话的负责人。成员偏好仅写入草稿。")}</p>
      <label className="flex items-center gap-2">{tr("成员偏好")}
        <select className={selectStyle} name="agent" value={preference} disabled={disabled} onChange={e=>choose(e.currentTarget.value)} aria-label={tr("执行成员")}>
          <option value="">{tr("自动分配")}</option>
          {unavailable && <option disabled value={preference}>{preference}</option>}
          {[...new Set([...original, ...agents])].map(a => <option key={a} value={a}>{agentShortName(a)}{original.includes(a) && tr(" · 原成员")}</option>)}
        </select>
      </label>
      <textarea required disabled={disabled} className="w-full p-3 min-h-24 rounded-lg border border-line" maxLength={5000}
        value={text} onChange={e => input(e.target.value)} aria-label={tr("修改要求")} placeholder={tr("请描述修改要求")}/>
      <div className="flex items-center gap-2 text-xs text-ink-secondary">
        <label className="flex gap-1 items-center cursor-pointer shrink-0">
          <input type="checkbox" name="attachItem" checked={attachItem} disabled={disabled} onChange={e=>include(e.currentTarget.checked)}/>{tr("随草稿附带此文件")}
        </label>
        <label className="inline-flex gap-1.5 items-center shrink-0 cursor-pointer focus-within:ring-1 rounded">
          <ImagePlus size={14}/>{tr("附带截图")}
          <input className="sr-only" type="file" disabled={disabled} accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            const supported = ['image/png','image/jpeg','image/webp'].includes(file.type) && file.size > 0 && file.size <= 10 * 1024 * 1024;
            invalidFile(supported ? '' : tr("请选择不超过 10 MB 的 PNG、JPEG 或 WebP 文件。"));
            attach(supported ? file : undefined);
          }}/>
        </label>
        <span className={'truncate ' + (invalid ? 'text-err' : '')}>{invalid || image?.name}</span>
        {(image || invalid) && <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={tr("移除截图")} onClick={() => { attach(undefined); invalidFile(''); }}>
          <X size={13}/>
        </Button>}
      </div>
      <p className="text-xs text-ink-muted">{tr("将成果信息和要求追加到当前对话草稿，确认后再发送。")}</p>
      {draft.text && !unavailable && <details className="text-xs text-ink-secondary">
        <summary className="cursor-pointer">{tr("预览将追加的文字")}</summary>
        <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all select-text">{feedbackText(draft,agents,attachItem)}</pre>
      </details>}
      {unavailable && <p role="alert" className="text-err">{tr("所选成员已不可用，请重新选择。")}</p>}
      {(stale || error) && <p role="alert" className="text-err break-all">{stale || error}</p>}
      <div className="flex justify-end gap-2">
        <Button disabled={disabled} type="button" variant="ghost" onClick={dismiss}>{tr("取消")}</Button>
        <Button type="submit" variant="primary" disabled={!canAdd}>{tr("添加到对话")}</Button>
      </div>
    </form>
  </Panel>;
}
