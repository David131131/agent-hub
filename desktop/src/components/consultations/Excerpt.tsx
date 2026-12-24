import { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Panel, selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';

export interface Source {
  id: string;
  name: string;
  text: string;
}

export function Excerpt({ sources, toLead, recipient, limit, initial = '', close, accept }: {
  sources: Source[]; toLead: boolean; recipient: string; limit: number; initial?: string;
  close: () => void; accept: (text: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [id, select] = useState(sources[0]?.id);
  const source = sources.find(s => s.id === id);
  const [excerpt, set] = useState(initial);
  const valid = source && excerpt.trim() && source.text.includes(excerpt) && excerpt.length <= limit;
  const action = toLead ? '带回 Lead 草稿' : '插入咨询草稿';
  return <Panel title={toLead ? '选段带回 Lead' : '引用主对话'} close={close}>
    <div className="flex items-center gap-2 text-xs text-ink-secondary">
      {toLead ? <span className="truncate">{source?.name}</span>
        : <select className={selectStyle + ' flex-1'} aria-label="选择主对话消息" value={id}
          onChange={e => { select(e.target.value); set(''); }}>
          {sources.map(s => <option key={s.id} value={s.id}>{s.name} · {s.text.slice(0, 50)}</option>)}
        </select>}
      <ArrowRight size={14} className="shrink-0"/><strong className="truncate max-w-[48%] text-ink">{recipient}</strong>
    </div>
    {source ? <>
      <label className="text-xs text-ink-secondary">
        在原文中选取一段，或按 ⌘ / Ctrl + A 全选
        <textarea key={id} ref={ref} readOnly aria-label="引用原文" value={source.text}
          className="mt-2 w-full resize-none h-[22vh] rounded-lg border border-line p-3 text-ink bg-canvas leading-relaxed"
          onSelect={e => {
            const input = e.currentTarget;
            set(input.value.slice(input.selectionStart, input.selectionEnd));
          }}/>
      </label>
      <div className="text-xs">
        <div className="flex items-center justify-between text-ink-secondary">
          <span>将追加的文字</span>
          <span className={excerpt.length > limit ? 'text-err' : ''}>{excerpt.length} / {limit}</span>
        </div>
        <p className="mt-1.5 max-h-[16vh] overflow-auto bg-hover rounded-lg p-2.5 whitespace-pre-wrap break-all select-text">
          {excerpt || '尚未选取文字'}
        </p>
      </div>
      <p className="text-xs text-ink-secondary">只追加以上文字，不带附件。确认后仍需手动发送。</p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => { ref.current?.focus(); ref.current?.select(); set(source.text); }}>选取全文</Button>
        <Button className="ml-auto" onClick={close}>取消</Button>
        <Button variant="primary" disabled={!valid} onClick={() => { if (valid) accept(excerpt); }}>{action}</Button>
      </div>
    </> : <p>这条消息已不可用，请重新选择。</p>}
  </Panel>;
}
