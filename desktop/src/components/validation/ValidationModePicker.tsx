import { useId } from 'react';
import { validationModes, type ValidationMode } from '../../../../src/core/validationPolicy';
import { tr } from '../../i18n';

interface Props {
  value: ValidationMode;
  onChange: (mode:ValidationMode)=>void;
  disabled?: boolean;
}

export function ValidationModePicker({value='smart',onChange,disabled}:Props) {
  const options: Record<ValidationMode,[string,string]> = {
    economy: [tr("节省"),tr("优先使用本机检查，减少不必要的重复自测。")],
    smart: [tr("智能"),tr("根据改动范围和风险安排自测与本机检查。")],
    deep: [tr("深度"),tr("进行更全面的自测和交叉验证，可能增加用量。")],
    native: [tr("原生优先"),tr("优先沿用原生 Agent 的验证方式。")],
  };
  const group = useId();
  return <fieldset data-validation-mode="" disabled={disabled} aria-describedby={group}
    className="@container app-no-drag min-w-0 space-y-2 text-xs text-ink disabled:opacity-60">
    <legend className="text-[13px] font-medium">{tr("验收策略")}</legend>
    <div className="grid grid-cols-2 @[360px]:grid-cols-4 gap-1 rounded-xl bg-hover p-1">
      {validationModes.map(mode => <label key={mode} className="min-w-0">
        <input className="peer sr-only" type="radio" name={group} value={mode}
          checked={value===mode} onChange={()=>onChange(mode)}/>
        <span className="flex items-center justify-center min-h-7 rounded-lg px-1 py-1 font-medium
          text-ink-secondary cursor-pointer peer-disabled:cursor-default peer-checked:text-ink
          peer-checked:bg-surface peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-activity">
          {options[mode][0]}
        </span>
      </label>)}
    </div>
    <div id={group} className="space-y-1 leading-relaxed text-ink-secondary">
      <p>{options[value][1]}</p>
      <p className="text-ink-muted">{tr("保留指定测试和必测项，不改变原生工具、权限或推理强度。")}</p>
    </div>
  </fieldset>;
}
