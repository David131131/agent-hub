import { useMemo, useState } from 'react';
import type { Check } from '../../shared/types';
import { RichText } from '../ui/RichText';
import { checkCounts, excerpt } from './model';

export function WorkReply({text,alwaysShow=false}:{text:string;alwaysShow?:boolean}) {
  const brief=useMemo(()=>alwaysShow ? undefined : excerpt(text),[text,alwaysShow]);
  const [open,expand]=useState(false);
  if (!brief) return <RichText text={text}/>;
  return <div className="space-y-1.5 min-w-0 [overflow-wrap:anywhere]">
    <RichText text={brief}/>
    <details onToggle={e=>expand(e.currentTarget.open)} className="text-xs text-ink-secondary">
      <summary className="cursor-pointer hover:text-ink">展开原始回复 · {text.length.toLocaleString()} 字符</summary>
      {open && <div className="mt-2 text-ink select-text"><RichText text={text}/></div>}
    </details>
  </div>;
}

export function EvidenceBrief({files,checks,next}:{files:string[];checks:Check[];next?:string}) {
  const n=checkCounts(checks);
  const issues=checks.filter(c=>c.state!=='passed');
  return <div className="text-xs leading-relaxed space-y-1 text-ink-secondary select-text [overflow-wrap:anywhere]">
    {!!files.length && <p className="flex items-baseline flex-wrap gap-x-2">
      {files.slice(0,2).map((f,i)=><code key={i} className="max-w-full text-[11px] rounded bg-hover px-1.5" title={f}>
        {f.length>66?'…'+f.slice(-65):f}</code>)}
      {files.length>2 && <span>另有 {files.length-2} 个文件</span>}
    </p>}
    {!!checks.length && <p className="flex gap-x-3 flex-wrap">
      {!!n.passed && <span>通过 {n.passed} 项</span>}
      {!!n.failed && <span className="text-err">失败 {n.failed} 项</span>}
      {!!n.skipped && <span className="text-warn">跳过 {n.skipped} 项</span>}
      {!!n.existing && <span className="text-warn">已有问题 {n.existing} 项</span>}
    </p>}
    {!!issues.length && <p className={n.failed?'text-err':'text-warn'}>
      {issues.sort((a,b)=>Number(b.state==='failed')-Number(a.state==='failed')).slice(0,2).map(c=>c.name).join('、')}
      {issues.length>2 && ' 等项目需核对'}
    </p>}
    {next && <p><span className="font-medium text-ink mr-2">下一步</span>{next}</p>}
  </div>;
}
