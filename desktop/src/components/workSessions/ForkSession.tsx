import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import type { WorkCommand, WorkSession, WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { GroupSurface } from './GroupSurface';
import { forkRequest } from './model';

import { inputTrend } from './inputTrend';

type Fork=Extract<WorkCommand,{type:'fork'}>;

export function ForkSession({session,state,disabled,confirm}:{
  session:WorkSession; state:WorkState; disabled:boolean; confirm:(request:Fork)=>void;
}) {
  const [pin,select]=useState<Fork>();
  const [notes,edit]=useState('');
  const open=()=>{edit('');select(request);};
  const request=forkRequest(state,session);
  const same=pin && request && pin.id===request.id && pin.projectKey===request.projectKey &&
    pin.candidateId===request.candidateId && pin.fingerprint===request.fingerprint && pin.head===request.head;
  const last=session.rounds.at(-1);
  const close=()=>select(undefined);
  const trend=inputTrend(session.rounds);
  return <>
    {request && trend && !disabled && <button type="button" className="text-xs text-warn truncate hover:underline cursor-pointer"
      title={tr("最近三轮报告的输入量持续上升。可查看详情并选择是否带摘要新开。")}
      onClick={open}>{tr("输入量上升")}</button>}
    {request && <Button size="sm" className="ml-auto shrink-0" disabled={disabled}
      onClick={open}>{tr("带摘要新开")}</Button>}
    {pin && <GroupSurface title={tr("选择接续方式")} close={close} footer={<>
      <Button variant="ghost" onClick={close}>{tr("继续原会话")}</Button>
      <Button className="ml-auto" variant="primary" disabled={disabled || !same}
        onClick={()=>{if (same && !disabled) {close();confirm(notes.trim()?{...pin,notes}:pin);}}}>{tr("确认新建草稿")}</Button>
    </>}>
      <p className="font-medium">{session.member.label} · {session.title}</p>
      <p className="text-xs text-ink-secondary">{tr("候选 ")}{pin.candidateId}{tr(" · 版本 ")}{pin.head}</p>
      {!same || disabled ? <p role="alert" className="text-warn">{tr("成员或候选状态已变化，请返回重新核对。")}</p> :
        <p>{tr("上轮")}{last?.tokens!==undefined ? tr("已报告 ")+last.tokens.toLocaleString()+' Token' : tr("用量未报告")}{tr("。新会话携带的历史更少，重读项目文件可能增加未缓存输入。")}</p>}
      {trend && same && <div className="bg-hover p-3 rounded-xl text-xs space-y-1">
        <p>{tr("最近三轮输入 Token")} · {trend.values.map(n=>n.toLocaleString()).join(' → ')}</p>
        <p>{trend.cache!==undefined ? tr("最近一轮已含缓存读取 {0} Token。",trend.cache.toLocaleString()) : ''}
          {tr("输入量包含本轮工具调用产生的上下文，不代表实际费用或剩余容量。")}</p>
      </div>}
      <div className="rounded-xl border border-line p-3 space-y-2">
        <strong>{tr("继续原会话")}</strong>
        <p>{tr("保留原草稿和已有上下文，按原生续接规则继续修改。")}</p>
      </div>
      <div className="rounded-xl border border-line p-3 space-y-2">
        <strong>{tr("带摘要新开")}</strong>
        <p>{tr("由同一成员从这个候选版本开始，创建可编辑的摘要草稿。不会复制原生线程、原会话草稿或附件。原会话保留。")}</p>
        {same && <label className="block space-y-1">
          <span>{tr("补充目标、限制或已确定的方案（可选）")}</span>
          <textarea value={notes} maxLength={2400} disabled={disabled} rows={3} data-fork-notes=""
            className="block w-full resize-y rounded-lg border border-line bg-surface px-3 py-2"
            placeholder={tr("只加入你希望新会话保留的文字")}
            onKeyDown={event=>{ if (event.key!=='Escape'||event.nativeEvent.isComposing)event.stopPropagation(); }}
            onChange={event=>edit(event.target.value)} />
          <span className="block text-xs text-ink-secondary">{tr("仅加入新草稿，原对话和附件不会自动带入。")} · {notes.length}/2400</span>
        </label>}
        <p>{tr("现在不会调用模型。请在新会话核对草稿后再执行。若原候选失效，需要重新选择。")}</p>
      </div>
    </GroupSurface>}
  </>;
}
