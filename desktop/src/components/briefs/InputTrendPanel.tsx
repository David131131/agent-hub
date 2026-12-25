import {language,tr} from '../../i18n/index.js';
import type {UsagePeriod, UsageRecord} from '../../../../src/core/usage';
import {inputSeries} from './inputSeries';

export function InputSeries({records,period}:{records:UsageRecord[];period:UsagePeriod}){
  const points=inputSeries(records,period);
  const peak=Math.max(1,...points.map(p=>p.input));
  if(!points.some(p=>p.reported))return null;
  const locale=language();
  const time=new Intl.DateTimeFormat(locale,period==='today'?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'});
  return <details className="text-xs text-ink-secondary">
    <summary className="cursor-pointer w-fit hover:text-ink">{tr("输入 Token 趋势")}</summary>
    <div className="max-h-44 my-2 overflow-auto space-y-1.5 tabular-nums">
      {points.map(p=><div key={p.at} className="flex items-center gap-3">
        <time className="w-20 shrink-0">{time.format(p.at)}</time>
        <span className="flex-1 h-1.5 rounded-full bg-hover overflow-hidden" aria-hidden="true">
          <span className="block h-full bg-ink-secondary rounded-full" style={{width:100*p.input/peak+'%'}}/>
        </span>
        <span className="w-20 text-right text-ink">{p.reported?p.input.toLocaleString(locale):'—'}</span>
        <span className="w-20 text-right">{p.reported} / {p.calls}</span>
        <span className="w-36 text-right">{tr("含缓存读取 {0}",p.cacheReports?p.includedCache.toLocaleString(locale)+(p.cacheReports<p.reported?' *':''):'—')}</span>
      </div>)}
    </div>
    <p className="leading-relaxed text-ink-muted">{tr("每行显示有记录的时段、输入量和明确报告输入的调用占比。缓存只统计已计入输入的部分，* 表示数据不全。")}</p>
  </details>;
}
