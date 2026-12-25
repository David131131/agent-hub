import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import { Archive, Download, FileText } from 'lucide-react';
import type { Artifact, ArtifactExportOptions } from '../../shared/artifacts';
import { Button } from '../ui/Button';
import { sizeLabel } from './format';
import { sources } from './model';
import { Panel } from './Panel';

export function ExportPanel({ item, files, runId, busy, error, save, close }: {
  item?: Artifact; files: Artifact[]; runId?: string; busy: boolean; error: string;
  save: (format: ArtifactExportOptions['format'], files: Artifact[]) => void; close: () => void;
}) {
  const [mode, change] = useState<'file'|'zip'|'report'>(item ? 'file' : 'report');
  const [picked, pick] = useState(() => new Set(item ? [item.id] : []));
  const choices = files.filter(a => a.availability === 'available');
  const chosen = choices.filter(a => picked.has(a.id));
  const total = chosen.some(a => a.size === undefined) ? tr("部分大小未知") : sizeLabel(chosen.reduce((n, a) => n + a.size!, 0));
  const options = [
    { value: 'file', label: tr("另存为"), icon: Download, enabled: !!item },
    { value: 'zip', label: tr("打包 ZIP"), icon: Archive, enabled: !!choices.length },
    { value: 'report', label: tr("交付报告"), icon: FileText, enabled: !!runId },
  ] as const;
  return <Panel title={tr("导出成果")} close={close}>
    <div className="flex gap-1 rounded-xl bg-hover p-1">
      {options.map(o => o.enabled && <button key={o.value} disabled={busy} aria-pressed={mode === o.value}
        className={'inline-flex items-center justify-center flex-1 gap-1.5 py-1.5 rounded-lg cursor-pointer ' +
          (mode === o.value ? 'surface-card' : 'text-ink-secondary')} onClick={() => change(o.value)}><o.icon size={14}/>{o.label}</button>)}
    </div>
    {mode === 'file' && item && <div>
      <p className="font-medium break-all">{item.name}</p>
      <p className="text-ink-muted mt-1 text-xs">{sources[item.source]} · {sizeLabel(item.size)}</p>
    </div>}
    {mode === 'report' && <div><p>{tr("Markdown 交付报告")}</p><p className="text-ink-muted text-xs mt-1">{runId}</p></div>}
    {mode === 'zip' && <>
      <div className="flex gap-2 items-center justify-between text-xs">
        <span>{tr("已选 ")}{chosen.length} / {choices.length}{tr(" 项 · ")}{total}</span>
        <button className="underline underline-offset-4 cursor-pointer" disabled={busy}
          onClick={() => pick(new Set(chosen.length ? [] : choices.slice(0, 500).map(a => a.id)))}>
          {chosen.length ? tr("清空选择") : choices.length > 500 ? tr("选择前 500 项") : tr("全选")}
        </button>
      </div>
      <div className="overflow-y-auto max-h-[36vh] rounded-xl border border-line p-1">
        {choices.map(a => <label key={a.id} className="flex gap-2 items-center rounded-lg hover:bg-hover cursor-pointer px-2 py-2 text-xs">
          <input type="checkbox" checked={picked.has(a.id)} disabled={busy || (!picked.has(a.id) && picked.size >= 500)}
            onChange={() => {
              const next = new Set(picked);
              if (next.has(a.id)) next.delete(a.id); else next.add(a.id);
              pick(next);
            }}/>
          <span className="min-w-0 flex-1 break-all">{a.name}<span className="block text-[11px] text-ink-muted">{sources[a.source]}</span></span>
          <span className="text-ink-muted">{sizeLabel(a.size)}</span>
        </label>)}
      </div>
      <p className="text-xs text-ink-muted">{tr("清单仅包含当前筛选中可导出的文件。请核对版本，移除不希望共享的内容。")}</p>
    </>}
    {error && <p role="alert" className="text-err break-all">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button variant="ghost" disabled={busy} onClick={close}>{tr("取消")}</Button>
      <Button variant="primary" disabled={busy || (mode === 'zip' && !chosen.length)}
        onClick={() => save(mode, mode === 'report' ? [] : mode === 'zip' ? chosen : [item!])}>
        <Download size={14}/>{busy ? tr("正在导出…") : tr("选择保存位置")}
      </Button>
    </div>
  </Panel>;
}
