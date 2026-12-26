import { useId } from 'react';
import { tr } from '../../i18n';
import { leadModes, type LeadMode } from '../../shared/leadRouting';

interface Props {
  value: LeadMode;
  onChange: (value: LeadMode) => void;
  disabled?: boolean;
}

export function LeadModePicker({ value, onChange, disabled }: Props) {
  const id = useId();
  const options: Record<LeadMode, [string, string]> = {
    smart: [tr("智能"), tr("根据需求选择本地判断或负责人规划。")],
    economy: [tr("节省"), tr("优先本地判断，尽量由一位成员完成。")],
    deep: [tr("深度"), tr("优先由负责人完整规划，可能增加模型调用。")],
    manual: [tr("手动"), tr("由你选择成员和分工，确认后执行。")],
  };
  return <fieldset disabled={disabled} aria-describedby={id}
    className="app-no-drag min-w-0 space-y-2 text-xs text-ink disabled:opacity-60">
    <legend className="font-medium text-[13px]">{tr("本项目的决策偏好")}</legend>
    <div className="grid grid-cols-4 gap-1 rounded-xl bg-hover p-1">
      {leadModes.map(mode => <label key={mode} className="min-w-0">
        <input type="radio" name={id} value={mode} checked={value===mode}
          className="peer sr-only" onChange={()=>onChange(mode)}/>
        <span className="flex min-h-7 items-center justify-center rounded-lg px-1 py-1 font-medium text-ink-secondary
          cursor-pointer peer-disabled:cursor-default peer-checked:bg-surface peer-checked:text-ink peer-checked:shadow-sm
          peer-focus-visible:ring-2 peer-focus-visible:ring-line-strong [overflow-wrap:anywhere]">
          {options[mode][0]}
        </span>
      </label>)}
    </div>
    <p id={id} className="leading-relaxed text-ink-secondary">{options[value][1]}</p>
  </fieldset>;
}
