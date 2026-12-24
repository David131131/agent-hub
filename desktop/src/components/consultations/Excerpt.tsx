import { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Panel, selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';

export interface Source {
  id: string;
  name: string;
  text: string;
  task?: boolean;
}

export function Excerpt({ sources, credit, recipient, limit, initial = '', close, accept }: {
  sources: Source[]; credit?: string; recipient: string; limit: number; initial?: string;
  close: () => void; accept: (text: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [id, select] = useState(sources.find(s => !s.task)?.id ?? '');
  const [include, toggle] = useState(true);
  const source = sources.find(s => s.id === id);
  const [excerpt, set] = useState(initial);
  const readSelection = () => {
    const input = ref.current;
    if (input) set(input.value.slice(input.selectionStart, input.selectionEnd));
  };
  const output = credit && include && excerpt ? credit + '\n' + excerpt : excerpt;
  const valid = source && excerpt.trim() && source.text.includes(excerpt) && output.length <= limit;
  const action = credit ? '带回 Lead 草稿' : '插入咨询草稿';
  return <Panel title={credit ? '选段带回 Lead' : '引用主对话'} close={close}>
    <div className="flex items-center gap-2 text-xs text-ink-secondary">
      {credit ? <span className="truncate">{source?.name}</span>
        : <select className={selectStyle + ' flex-1'} aria-label="选择主对话消息或任务" value={id}
          onChange={e => {
            const next = sources.find(s => s.id === e.target.value);
            select(e.target.value);
            set(next?.task ? next.text : '');
          }}>
          <option value="" disabled>选择主对话消息或任务</option>
          {sources.map(s => <option key={s.id} value={s.id}>
            {s.task ? s.name : s.name + ' · ' + s.text.slice(0, 50)}
          </option>)}
        </select>}
      <ArrowRight size={14} className="shrink-0"/><strong className="truncate max-w-[48%] text-ink">{recipient}</strong>
    </div>
    {source ? <>
      {source.task ? <p className="text-xs text-ink-secondary">只引用任务标题、状态和运行号，不附带日志。</p>
        : <label className="text-xs text-ink-secondary">
          在原文中选取一段，或按 ⌘ / Ctrl + A 全选
          <textarea key={id} ref={ref} readOnly aria-label="引用原文" value={source.text}
            className="mt-2 w-full resize-none h-[19vh] rounded-lg border border-line p-3 text-ink bg-canvas leading-relaxed"
            onSelect={readSelection} onMouseUp={readSelection} onKeyUp={readSelection}/>
        </label>}
      {credit && <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={include} onChange={e => toggle(e.target.checked)}/>附上成员、模型和原项目名称
      </label>}
      <div className="text-xs">
        <div className="flex items-center justify-between text-ink-secondary">
          <span>将追加的文字</span>
          <span className={output.length > limit ? 'text-err' : ''}>{output.length} / {limit}</span>
        </div>
        <p data-excerpt="" className="mt-1.5 max-h-[14vh] overflow-auto bg-hover rounded-lg p-2.5 whitespace-pre-wrap break-all select-text">
          {output || '尚未选取文字'}
        </p>
      </div>
      <p className="text-xs text-ink-secondary">只追加以上文字，不带附件。确认后仍需手动发送。</p>
      <div className="flex items-center gap-2">
        {!source.task && <Button size="sm" variant="ghost" onClick={() => {
          ref.current?.focus(); ref.current?.select(); set(source.text);
        }}>选取全文</Button>}
        <Button className="ml-auto" onClick={close}>取消</Button>
        <Button variant="primary" disabled={!valid} onClick={() => { if (valid) accept(output); }}>{action}</Button>
      </div>
    </> : <p>{sources.length ? '请选择要引用的内容。' : '暂无可引用的主对话消息或任务。'}</p>}
  </Panel>;
}
