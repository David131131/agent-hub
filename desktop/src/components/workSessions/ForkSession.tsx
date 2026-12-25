import { useState } from 'react';
import type { WorkCommand, WorkSession, WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { GroupSurface } from './GroupSurface';
import { forkRequest } from './model';

type Fork=Extract<WorkCommand,{type:'fork'}>;

export function ForkSession({session,state,disabled,confirm}:{
  session:WorkSession; state:WorkState; disabled:boolean; confirm:(request:Fork)=>void;
}) {
  const [pin,select]=useState<Fork>();
  const request=forkRequest(state,session);
  const same=pin && request && pin.id===request.id && pin.projectKey===request.projectKey &&
    pin.candidateId===request.candidateId && pin.fingerprint===request.fingerprint && pin.head===request.head;
  const last=session.rounds.at(-1);
  const close=()=>select(undefined);
  return <>
    {request && <Button size="sm" className="ml-auto shrink-0" disabled={disabled}
      onClick={()=>select(request)}>带摘要新开</Button>}
    {pin && <GroupSurface title="选择接续方式" close={close} footer={<>
      <Button variant="ghost" onClick={close}>继续原会话</Button>
      <Button className="ml-auto" variant="primary" disabled={disabled || !same}
        onClick={()=>{if (same && !disabled) {close();confirm(pin);}}}>确认新建草稿</Button>
    </>}>
      <p className="font-medium">{session.member.label} · {session.title}</p>
      <p className="text-xs text-ink-secondary">候选 {pin.candidateId} · 版本 {pin.head}</p>
      {!same || disabled ? <p role="alert" className="text-warn">成员或候选状态已变化，请返回重新核对。</p> :
        <p>上轮{last?.tokens!==undefined ? '已报告 '+last.tokens.toLocaleString()+' Token' : '用量未报告'}。新开可减少历史上下文，实际用量取决于成员的处理方式。</p>}
      <div className="rounded-xl border border-line p-3 space-y-2">
        <strong>继续原会话</strong>
        <p>保留原草稿和已有上下文，按原生续接规则继续修改。</p>
      </div>
      <div className="rounded-xl border border-line p-3 space-y-2">
        <strong>带摘要新开</strong>
        <p>由同一成员从这个候选版本开始，创建可编辑的摘要草稿。不会复制原生线程、原会话草稿或附件。原会话保留。</p>
        <p>现在不会调用模型。请在新会话核对草稿后再执行。若原候选失效，需要重新选择。</p>
      </div>
    </GroupSurface>}
  </>;
}
