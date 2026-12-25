import { tr } from '../../i18n/index.js';
import { field, hint } from './GroupSurface';
import { fileId, fileLimit, type Material, type PatchMode, type SelectedMaterial } from './handoff';
import { CoverageNotice, ReviewMode } from './ReviewMode';

type Props = {
  available: Material[];
  files: string[];
  selected: SelectedMaterial[];
  mode: PatchMode;
  selectMode: (mode: PatchMode) => void;
  waiting: string;
  disabled: boolean;
  change: (parts: SelectedMaterial[]) => void;
  load: (name: string) => void;
};

export function ReviewMaterials({available, files, selected, mode, selectMode, waiting, disabled, change, load}: Props) {
  const count = selected.filter(item => item.id.startsWith('file:')).length;
  const row = (id: string, title: string, source?: Material) => {
    const item = selected.find(part => part.id === id);
    const material = item || source;
    const issue = material?.issue;
    const full = !source && !item && count >= fileLimit;
    return <div key={id} className="py-1.5">
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" aria-label={title} disabled={disabled || full || !!source?.issue}
          checked={!!item} onChange={() => {
            if (item) change(selected.filter(part => part !== item));
            else if (source) change([...selected, source]);
            else load(title);
          }}/>
        <span className="truncate min-w-0" title={title}>{title}</span>
        <span className="ml-auto shrink-0 text-ink-muted text-xs">
          {!source && waiting === title ? tr("正在读取…") : issue ? tr("已排除") :
            material ? tr("{0} 字", material.text.length) : ''}
        </span>
      </label>
      {issue && <p className={hint}>{issue}</p>}
      {item && !issue && <>
        {item.coverage ? <CoverageNotice item={item}/> : item.shortened && <p className={hint}>{tr("材料已节选，请核对上下文。")}</p>}
        <textarea aria-label={tr("编辑{0}", title)} className={field + ' mt-1 block text-xs' + (source?'':' font-mono [field-sizing:content] min-h-16 max-h-64')}
          rows={Math.min(5, Math.ceil(item.text.length / 46) + item.text.split('\n').length)}
          maxLength={8001} disabled={disabled} value={item.text}
          onChange={e => change(selected.map(part => part === item ? {...item, text:e.target.value, edited:true} : part))}/>
      </>}
    </div>;
  };
  return <section className="rounded-xl border border-line px-3 py-2 bg-surface">
    <h3 className="font-semibold">{tr("精简交接材料")}</h3>
    <p className={hint}>{tr("本机整理，勾选后可以删改。不附带日志、附件或其他对话。")}</p>
    {available.map(part => row(part.id, part.title, part))}
    {!!files.length && <>
      <h4 className="text-xs text-ink-secondary pt-2 border-t border-line">
        {tr("文件差异 · 只读勾选的文件，最多 {0} 个", fileLimit)}
      </h4>
      <ReviewMode mode={mode} select={selectMode} disabled={disabled}/>
      <div className="max-h-80 overflow-auto">
        {files.map(name => row(fileId(name), name))}
      </div>
    </>}
  </section>;
}
