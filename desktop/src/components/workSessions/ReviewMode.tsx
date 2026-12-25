import { tr } from '../../i18n/index.js';
import { hint } from './GroupSurface';
import type { Material, PatchMode } from './handoff';

export function ReviewMode({mode, select, disabled}: {
  mode: PatchMode; select: (mode: PatchMode) => void; disabled: boolean;
}) {
  const options = [['changes',tr("精简")], ['context',tr("必要上下文")]] as const;
  return <div className="pt-2 pb-1 space-y-1.5">
    <div role="group" aria-label={tr("差异节选方式")} className="flex gap-1 p-1 bg-hover rounded-lg">
      {options.map(([id,title])=><button key={id} type="button" aria-pressed={mode===id}
        className={'flex-1 rounded-md py-1 px-2 text-xs cursor-pointer disabled:opacity-60 '+(mode===id
          ? 'font-medium bg-surface text-ink shadow-xs' : 'text-ink-secondary hover:text-ink')}
        disabled={disabled} onClick={()=>select(id)}>{title}</button>)}
    </div>
    <p className={hint}>{mode==='context'
      ? tr("优先保留变动行，再从同段差异补充相关定义和条件。可能有遗漏，请核对原文。")
      : tr("只提取变动行和位置。若缺少依据，请切换到必要上下文或手动选段。")}
      {' '}{tr("每份自动节选最多 1200 字。两种模式分别保留编辑。")}</p>
  </div>;
}

export function CoverageNotice({item}: {item: Material}) {
  const info=item.coverage;
  if (!info) return null;
  const partial=info.included<info.changed;
  const caution=info.truncated || partial || info.uncertain;
  return <p className={'mt-1 text-xs leading-relaxed '+(caution?'text-warn':'text-ink-secondary')}>
    {item.edited ? tr("已手动编辑，请以预览为准。")
      : tr("已保留 {0}/{1} 行变动，附 {2} 行上下文。",info.included,info.changed,info.context)}
    {' '}{info.truncated ? tr("原始差异已截断，后续内容未知。")
      : partial ? tr("节选超出预算，部分变动未包含。")
      : info.mode==='context' && info.uncertain ? tr("无法确认上下文是否足够，建议手动补充。") : ''}
  </p>;
}
