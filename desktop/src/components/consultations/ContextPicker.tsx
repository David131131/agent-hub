import { tr, language } from '../../i18n/index.js';
import type { ConsultationTopic, ConsultationMessage } from '../../shared/consultations';
import { RichText } from '../ui/RichText';

export type ContextChoice = 'recent' | 'native' | 'resume' | 'current';

export function ContextPicker({topic, canStart, value, onChange, disabled}:{
  topic:ConsultationTopic; canStart:boolean; value:ContextChoice;
  onChange:(value:ContextChoice)=>void; disabled:boolean;
}) {
  if (topic.member.continuation !== 'transcript' || (!canStart && !topic.messages.length)) return null;
  return <select aria-label={tr("本轮上下文")} value={value} disabled={disabled}
    className="text-xs text-ink-secondary bg-transparent min-w-0 max-w-[35%] cursor-pointer truncate focus:text-ink"
    onChange={event=>onChange(event.target.value as ContextChoice)}>
    <option value="recent">{tr("最近对话")}</option>
    {topic.messages.length > 0 && <option value="current">{tr("仅本次问题")}</option>}
    {canStart && topic.nativeReady===undefined && <option value="native">{tr("开启原生续接")}</option>}
    {canStart && topic.nativeReady && <option value="resume">{tr("继续原生会话")}</option>}
  </select>;
}

export function ContextNote({topic,choice}:{topic:ConsultationTopic;choice:ContextChoice}) {
  if (topic.member.continuation !== 'transcript') return null;
  const note=topic.nativeReady===false ? tr("上次的原生会话暂无法核对。发送后将重新开始。") :
    topic.nativeReady && choice!=='resume' ? tr("这次发送后将不再续接之前的原生会话。") :
    choice==='native' ? tr("按最近对话新开只读原生会话。后续由 Codex 保持上下文，长会话仍可能增加用量。") :
    choice==='current' ? tr("本轮只附上新问题和所选附件，之前的对话仍保留。") : '';
  return note ? <div className="text-xs text-ink-secondary" role="status">{note}</div> : null;
}

export function LastAnswer({topic,text,hasFiles}:{topic:ConsultationTopic;text:string;hasFiles:boolean}) {
  if(hasFiles || !text.trim() || topic.phase!=='idle') return null;
  const question=topic.messages.at(-2), answer=topic.messages.at(-1);
  if(question?.role!=='user' || question.files?.length || answer?.role!=='assistant' ||
    question.text!==text.trim() || !answer.text.trim()) return null;
  return <details className="rounded-lg bg-hover px-3 py-1.5 text-xs text-ink-secondary">
    <summary className="cursor-pointer">{tr("与上次问题相同，查看已有答复")} · {tr("不调用模型")}</summary>
    <div className="max-h-44 overflow-auto select-text text-ink pt-2">
      <div className="text-xs text-ink-muted">{new Date(answer.at).toLocaleString(language())} · {tr("项目内容可能已变更，发送将重新提问。")}</div>
      <RichText text={answer.text}/>
    </div>
  </details>;
}

export function TurnUsage({message}:{message?:ConsultationMessage}) {
  const usage=message?.usage;
  if(!usage) return null;
  const number=(n?:number)=>n===undefined?tr("未报告"):n.toLocaleString(language());
  return <div className="tabular-nums select-text">
    {tr("最近一次")} · {usage.context==='native'?tr("原生续接"):usage.context==='history'?tr("最近对话"):tr("新上下文")}
    {' · '}{number(usage.elapsedMs)} ms · {tr("输入")} {number(usage.input)} · {tr("输出")} {number(usage.output)}
    {usage.cacheRead!==undefined && <> · {tr("缓存读取")} {number(usage.cacheRead)}</>}
  </div>;
}
