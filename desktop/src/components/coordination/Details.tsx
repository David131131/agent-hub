import { useRef, useState } from 'react';
import type { CoordinationProps, CoordinationRecord } from '../../shared/coordination';
import type { WorkCombination, WorkRound } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { GroupSurface } from '../workSessions/GroupSurface';
import { checkName, continuityName, usage, verificationName } from '../workSessions/model';
import { combinationLabel, reviewText, taskLabel } from './model';

type Result = WorkRound | WorkCombination;
const box = 'rounded-xl border border-line bg-surface p-3 space-y-2 text-xs leading-relaxed';
const field = 'block w-full rounded-lg bg-canvas border border-line px-2.5 py-2 mt-1 text-[13px]';

export function outdated(result: Result) {
  return 'inputs' in result && !!result.stale;
}
export function verification(result: Result) {
  if (outdated(result)) return '版本已过期，结论仅供历史参考';
  return result.verification ? verificationName[result.verification] : '未记录检查结论';
}

export function Evidence({result, title, close, prompt, acceptance}:{
  result: Result; title: string; close:()=>void; prompt?:string; acceptance?:string;
}) {
  const combo = 'inputs' in result;
  return <GroupSurface title="版本与证据" close={close}>
    <div className="space-y-1">
      <strong>{title}</strong>
      <p>{combo ? combinationLabel[result.phase] : taskLabel[result.phase]} · {verification(result)}</p>
      {result.message && <p className="text-ink-secondary">{result.message}</p>}
    </div>
    <div className={box + ' select-text'}>
      <p>运行号　{result.id}</p>
      {combo ? result.inputs.map((id,i)=><p key={id}>输入 {i+1}　{id} · {result.heads[i]}</p>)
        : <>
          <p>起点　{result.from || '未记录'}</p>
          <p>{result.continuity ? continuityName[result.continuity] : '续接情况未记录'} · {usage(result)}</p>
        </>}
      <p>版本　{result.head || '未记录'}</p>
      {combo && !!result.overlaps.length && <p className="text-warn">交叠文件　{result.overlaps.join('、')}</p>}
      <details>
        <summary className="cursor-pointer">变更文件 · {result.files.length}</summary>
        <ul className="font-mono mt-2">{result.files.map((file,i)=><li key={i}>{file}</li>)}</ul>
      </details>
    </div>
    <div className={box}>
      <strong>{combo ? '组合版本检查' : '成员检查'}</strong>
      {!combo && <p>检查记录仅对应这一轮，不代表组合版本已通过。</p>}
      {acceptance && <p className="whitespace-pre-wrap">验收条件　{acceptance}</p>}
      <p className="text-ink-muted">未被检查覆盖的条件仍需人工核对。</p>
      {!result.checks.length && <p>没有检查明细</p>}
      {result.checks.map((check,i)=><details key={i} open={check.state==='failed'}>
        <summary className="cursor-pointer">
          <span className={check.state==='failed'?'text-err':'text-ink-secondary'}>{checkName[check.state]}</span>
          {' · '}{check.name}{check.durationMs!=null && ' · '+check.durationMs+' ms'}
        </summary>
        <pre className="font-mono mt-2 select-text whitespace-pre-wrap break-all max-h-56 overflow-auto rounded-lg bg-hover p-2">
          {check.detail || '未记录详细输出'}
        </pre>
      </details>)}
    </div>
    {!combo && !!result.activity.length && <details className={box}>
      <summary className="cursor-pointer">成员活动 · {result.activity.length}</summary>
      <ol className="list-decimal pl-5 select-text">{result.activity.map((label,i)=><li key={i}>{label}</li>)}</ol>
    </details>}
    {prompt && <details className={box}>
      <summary className="cursor-pointer">获准的任务说明</summary>
      <p className="select-text whitespace-pre-wrap">{prompt}</p>
    </details>}
  </GroupSurface>;
}

export function Consult({record,reviewers,onConsultDraft,close,disabled}: Pick<CoordinationProps,'reviewers'|'onConsultDraft'> & {
  record:CoordinationRecord; close:()=>void; disabled:boolean;
}) {
  const [selected, select] = useState<CoordinationProps['reviewers'][number]>();
  const materials = reviewText(record);
  const [snapshot, capture] = useState(materials);
  const [text, write] = useState(materials);
  const changed = snapshot!==materials;
  const [error, fail] = useState('');
  const [pending, wait] = useState(false);
  const locked = useRef(false);
  const reviewer = reviewers.find(m=>m.id===selected?.id && m.fingerprint===selected.fingerprint);
  const valid = !disabled && !changed && reviewer && !reviewer.blocked && !!reviewer.fingerprint && !!text.trim() && text.length<=8000;
  async function send() {
    if (locked.current || !valid || !reviewer) return;
    locked.current = true;
    wait(true);
    fail('');
    try {
      await onConsultDraft(reviewer.id,text,reviewer.fingerprint);
      close();
    } catch(e) {
      fail(e instanceof Error ? e.message : '未能追加到咨询草稿。');
    } finally {
      locked.current = false;
      wait(false);
    }
  }
  return <GroupSurface title="独立评审草稿" close={pending ? ()=>{} : close} error={error} footer={<>
    <Button disabled={pending} variant="ghost" onClick={close}>取消</Button>
    <Button className="ml-auto" variant="primary" disabled={pending || !valid} onClick={()=>void send()}>追加到咨询草稿</Button>
  </>}>
    <p>仅把下方文字交给所选成员的只读咨询草稿。请移除敏感内容。不会附带私聊、项目文件或截图，也不会自动发送。</p>
    <label className="block">评审成员
      <select className={field} aria-label="评审成员" value={reviewer?.id ?? ''} disabled={pending}
        onChange={e=>select(reviewers.find(m=>m.id===e.target.value))}>
        <option value="">请选择一位成员</option>
        {reviewers.map(m=><option key={m.id} value={m.id} disabled={!!m.blocked}>
          {m.name} · {m.id}{m.model && ' · '+m.model}{m.blocked && ' · '+m.blocked}
        </option>)}
      </select>
    </label>
    {selected && !reviewer && <p role="alert" className="text-warn">成员配置已变更，请重新选择。</p>}
    {disabled ? <p role="alert" className="text-warn">暂时无法核对进度，请保留文字并刷新协调记录。</p> :
      changed && <div className="space-y-1.5">
        <p role="alert" className="text-warn">协调进度已变化，已保留你的文字。请核对最新记录后再追加。</p>
        <details className={box}><summary className="cursor-pointer">最新记录</summary>
          <p className="whitespace-pre-wrap">{materials}</p>
        </details>
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" disabled={pending} onClick={()=>{capture(materials);write(materials);}}>用最新记录替换</Button>
          <Button size="sm" disabled={pending} onClick={()=>capture(materials)}>已核对，保留现有文字</Button>
        </div>
      </div>}
    <label className="block">材料预览
      <textarea className={field} aria-label="评审材料" disabled={pending} rows={10} maxLength={8000}
        value={text} onChange={e=>write(e.target.value)}/>
    </label>
    <p className="text-xs text-ink-secondary">评审成员基于原项目与这些文字判断。需要额外调用时，请在咨询会话中手动确认。</p>
  </GroupSurface>;
}
