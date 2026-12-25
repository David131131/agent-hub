import { useRef, useState } from 'react';
import { tr } from '../../i18n/index.js';
import type { CoordinationRecord } from '../../shared/coordination';
import { Button } from '../ui/Button';
import { GroupSurface, field, hint } from '../workSessions/GroupSurface';
import { offerFor, sameOffer, validAssignment, type Assignment } from './guidance';

type Props = {
  source:CoordinationRecord; current:CoordinationRecord; taskId:string;
  stale:boolean; busy:boolean; close:()=>void;
  submit:(command:Assignment)=>Promise<CoordinationRecord | undefined>;
};

export function ReassignDraft({source,current,taskId,stale,busy,close,submit}: Props) {
  const offer=offerFor(source,taskId);
  const original=source.grant.tasks.find(t=>t.taskId===taskId);
  const [member,pick]=useState('');
  const lock=useRef(false);
  if (!offer || !original) return null;
  const recipient=offer.members.find(m=>m.id===member);
  const command:Assignment|undefined=recipient && {
    type:'reassign', id:source.grant.id, taskId, revision:offer.revision,
    member:recipient.id, fingerprint:recipient.fingerprint,
  };
  const changed=stale || !sameOffer(source,current,taskId) || !!command && !validAssignment(source,current,command);
  async function confirm() {
    if (lock.current || !command || busy || changed) return;
    lock.current=true;
    try { await submit(command); close(); }
    finally { lock.current=false; }
  }
  function dismiss(event?:{preventDefault:()=>void}) {
    if (busy || lock.current) event?.preventDefault();
    else close();
  }
  return <GroupSurface title={tr("调整分工草稿")} close={dismiss}
    error={changed ? tr("分工或成员已变化，请刷新后重新确认。") : undefined}
    footer={<>
      <Button variant="ghost" disabled={busy} onClick={close}>{tr("取消")}</Button>
      <Button className="ml-auto" variant="primary" disabled={!command || changed || busy}
        onClick={()=>void confirm()}>{busy?tr("核对中…"):tr("确认生成独立草稿")}</Button>
    </>}>
    <div className="space-y-1">
      <strong>{original.title}</strong>
      <p className={hint}>{tr("原负责人")} · {original.label}</p>
    </div>
    <label className="block">{tr("接收成员")}
      <select className={field+' mt-1'} value={member} disabled={busy || changed}
        aria-label={tr("接收成员")} onChange={e=>pick(e.target.value)}>
        <option value="">{tr("选择一名成员")}</option>
        {offer.members.map(m=><option key={m.id} value={m.id} disabled={!!m.blocked || !m.fingerprint}>
          {m.label} · {m.id}{m.blocked && ' · '+m.blocked}
        </option>)}
      </select>
    </label>
    <p className={hint}>{tr("为所选成员新建独立工作会话，只写入以下草稿。不会自动派发或停止原任务。")}</p>
    <pre className="select-text bg-surface border border-line rounded-xl p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{offer.text}</pre>
  </GroupSurface>;
}
