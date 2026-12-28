import { useLayoutEffect, useRef, useState } from 'react';
import { Repeat2 } from 'lucide-react';
import { tr, language } from '../../i18n';
import { measuredContext } from '../efficiency/context';
import type { WorkRound } from '../../shared/workSessions';
import type { ValidationProgress } from '../../../../src/core/validationPolicy';
import { Button } from '../ui/Button';
import { active } from '../workSessions/model';
import { reminder, suggestFork } from '../efficiency/model';
import { evidenceText, ValidationRecord } from '../efficiency/UsageEfficiency';

interface Props {
  round: WorkRound;
  history?: readonly WorkRound[];
  onDraft?: (text:string)=>void | Promise<void>;
}

export function RoundEfficiency({round,history,onDraft}:Props) {
  if (!round.validation) return null;
  const signal = reminder(round);
  if (signal) {
    // Keep an edit across updates to the same streak, never across a fresh series.
    const start = round.validation.checks - signal.count;
    return <Suggestion key={[round.id,signal.kind,signal.result,signal.period,start].join(':')} signal={signal} onDraft={onDraft}/>;
  }
  if (active(round)) return null;
  const context = measuredContext(round,history);
  return <>
    <ValidationRecord entry={round.validation}/>
    {context && <div data-work-context="" className="border-t border-line mt-2 pt-2 space-y-1 text-xs text-ink-secondary tabular-nums">
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 items-baseline">
        {context.net!=null && <>
          <dt>{tr("未缓存输入与输出")}</dt>
          <dd className="text-right text-ink">{tr("{0} Token",context.net.toLocaleString(language()))}</dd>
        </>}
        {context.verified>0 && <>
          <dt>{tr("连续确认原生续接")}</dt>
          <dd className="text-right text-ink">{tr("{0} 轮",context.verified)}</dd>
        </>}
        {context.growth!=null && <>
          <dt>{tr("输入量与两轮前相比")}</dt>
          <dd className="text-right text-ink">{context.growth.toLocaleString(language(),{signDisplay:'exceptZero'})}%</dd>
        </>}
      </dl>
      <details className="text-ink-muted">
        <summary className="cursor-pointer hover:text-ink">{tr("如何解读用量")}</summary>
        {tr("按整轮报告统计，含工具往返。无法据此计算费用或剩余容量。")}
      </details>
    </div>}
    {suggestFork(round,history) && <p className="text-xs text-ink-secondary">
      {tr("连续三轮输入量上升。如有「带摘要新开」选项，可用它精简上下文。")}
    </p>}
  </>;
}

function Suggestion({signal,onDraft}:{signal:ValidationProgress;onDraft:Props['onDraft']}) {
  const [ignored,ignore] = useState<ValidationProgress['level']>();
  const [text,edit] = useState<string>();
  const [status,set] = useState<'idle'|'adding'|'added'|'failed'>('idle');
  const lock = useRef(false);
  const trigger = useRef<HTMLDivElement>(null);
  const pending = status==='adding';
  const wrap = signal.level==='wrap';
  const label = wrap ? tr("建议收尾") : tr("起草建议");
  const initial = signal.result==='failed'
    ? tr("请先核对重复失败的原因，保留复现所需的测试。若仍有阻碍，请说明失败位置、已尝试的方法和待验证项。")
    : tr("请保留指定测试和项目必测项。若没有新的改动或问题，请汇总已验证的结果和未覆盖的部分，再结束本轮自测。");
  const returning = useRef(false);
  useLayoutEffect(()=>{
    if (returning.current) {trigger.current?.querySelector<HTMLButtonElement>('button:last-child')?.focus();returning.current=false;}
  },[text]);
  function cancel() {
    if (lock.current) return;
    returning.current=true;
    set('idle');
    edit(undefined);
  }
  async function append() {
    const value=text?.trim();
    if (!value || !onDraft || lock.current) return;
    lock.current=true;
    set('adding');
    try {
      await onDraft(value);
      set('added');
      edit(undefined);
    } catch {
      lock.current=false;
      set('failed');
    }
  }
  if (status==='added') return <p className="text-xs text-ink-secondary" role="status">{tr("已添加到草稿，尚未发送。")}</p>;
  if (ignored===signal.level) return null;
  return <section data-validation-reminder="" className="app-no-drag rounded-xl bg-hover px-3 py-2 space-y-2 text-xs leading-relaxed [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 grow basis-52">
        <p role="status" className="flex gap-1.5 items-center font-medium text-ink">
          <Repeat2 size={14} className="text-warn shrink-0"/>
          {wrap ? tr("多次重复验证，建议核对是否可以收尾") : tr("成员可能在重复验证")}
        </p>
        <p className="text-ink-secondary">{evidenceText(signal)}</p>
      </div>
      <div ref={trigger} className={text!==undefined && onDraft?'hidden':'flex flex-wrap gap-1 items-center'}>
        <Button type="button" size="sm" variant="ghost" onClick={()=>ignore(signal.level)}>{tr("继续观察")}</Button>
        {onDraft && <Button type="button" size="sm" onClick={()=>edit(initial)}>{label}</Button>}
      </div>
    </div>
    {onDraft && text!==undefined && <div className="space-y-1.5">
      <textarea aria-label={tr("自测建议草稿")} rows={3} autoFocus value={text} disabled={pending} maxLength={4000}
        className="block w-full resize-y rounded-lg bg-surface border border-line p-2 text-ink"
        onChange={e=>edit(e.target.value)} onKeyDown={e=>{
          e.stopPropagation();
          if (e.key==='Escape' && !e.nativeEvent.isComposing) {e.preventDefault();cancel();}
        }}/>
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="grow basis-48 text-ink-secondary">{tr("仅追加到当前会话草稿，不会发送或暂停任务。")}</p>
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>{tr("取消")}</Button>
          <Button type="button" size="sm" variant="primary" disabled={pending || !text.trim()} onClick={()=>void append()}>
            {pending ? tr("正在添加…") : tr("追加到草稿")}
          </Button>
        </div>
      </div>
      {status==='failed' && <p role="alert" className="text-err">{tr("未能追加草稿，请核对当前会话和剩余字数。")}</p>}
    </div>}
  </section>;
}
