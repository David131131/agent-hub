import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { Artifact, ArtifactFeedbackDraft, DeliverablesProps } from '../../shared/artifacts';
import { agentShortName } from '../../shared/routing';
import { Button } from '../ui/Button';
import { sources, toRef } from './model';
import { Panel, selectStyle } from './Panel';

export function FeedbackPanel({ item, agents, busy, error, submit, close }: Pick<DeliverablesProps, 'agents'> & {
  item: Artifact; busy: boolean; error: string; submit: DeliverablesProps['onFeedback']; close: () => void;
}) {
  const [text, input] = useState('');
  const [image, attach] = useState<File>();
  const [invalid, invalidFile] = useState('');
  const original = item.agents?.filter(a => agents.includes(a)) ?? [];
  return <Panel title={tr("继续修改")} close={close}>
    <div className="rounded-lg bg-hover p-3 text-ink-secondary">
      <p className="break-all font-medium text-ink">{item.name}</p>
      <p className="mt-1 text-xs">{sources[item.source]}{item.runId && ' · ' + item.runId}</p>
      {item.source === 'candidate' && <p className="mt-2 text-warn text-xs">{tr("修改目标是当前项目。可先采纳候选版本，或保留候选并在当前项目修改。")}</p>}
      {['snapshot','before'].includes(item.source) && <p className="mt-2 text-warn text-xs">{tr("历史版本仅供参考，修改目标是当前项目。")}</p>}
    </div>
    <form className="space-y-3" onSubmit={e => {
      e.preventDefault();
      if (!text.trim() || busy || invalid) return;
      const data = new FormData(e.currentTarget);
      const agent = agents.find(a => a === data.get('agent'));
      const draft: ArtifactFeedbackDraft & { attachItem?: boolean } = {
        item: toRef(item), text: text.trim(), agent, attachment: image, attachItem: data.has('attachItem'),
      };
      void submit(draft);
    }}>
      <label className="flex items-center gap-2">{tr("成员偏好")}
        <select className={selectStyle} name="agent" aria-label={tr("执行成员")}>
          <option value="">{tr("自动分配")}</option>
          {[...new Set([...original, ...agents])].map(a => <option key={a} value={a}>{agentShortName(a)}{original.includes(a) && tr(" · 原成员")}</option>)}
        </select>
      </label>
      <textarea required className="w-full p-3 min-h-28 rounded-lg border border-line" maxLength={5000}
        value={text} onChange={e => input(e.target.value)} aria-label={tr("修改要求")} placeholder={tr("请描述修改要求")}/>
      <div className="flex items-center gap-2 text-xs text-ink-secondary">
        <label className="flex gap-1 items-center cursor-pointer shrink-0">
          <input type="checkbox" name="attachItem"/>{tr("随草稿附带此文件")}
        </label>
        <label className="inline-flex gap-1.5 items-center shrink-0 cursor-pointer focus-within:ring-1 rounded">
          <ImagePlus size={14}/>{tr("附带截图")}
          <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            const supported = ['image/png','image/jpeg','image/webp'].includes(file.type) && file.size > 0 && file.size <= 10 * 1024 * 1024;
            invalidFile(supported ? '' : tr("请选择不超过 10 MB 的 PNG、JPEG 或 WebP 文件。"));
            attach(supported ? file : undefined);
          }}/>
        </label>
        <span className={'truncate ' + (invalid ? 'text-err' : '')}>{invalid || image?.name}</span>
        {(image || invalid) && <Button type="button" variant="ghost" size="sm" aria-label={tr("移除截图")} onClick={() => { attach(undefined); invalidFile(''); }}>
          <X size={13}/>
        </Button>}
      </div>
      <p className="text-xs text-ink-muted">{tr("将成果信息和要求追加到当前对话草稿，确认后再发送。")}</p>
      {error && <p role="alert" className="text-err break-all">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button disabled={busy} type="button" variant="ghost" onClick={close}>{tr("取消")}</Button>
        <Button type="submit" variant="primary" disabled={busy || !text.trim() || !!invalid}>{tr("添加到对话")}</Button>
      </div>
    </form>
  </Panel>;
}
