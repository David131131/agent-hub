import { tr } from '../../i18n/index.js';
import { useRef, useState, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { Panel, selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';

export interface Source {
  id: string;
  name: string;
  text: string;
  task?: boolean;
}

export interface WorkReturn {
  newTask?: boolean;
  label: string;
  info: ReactNode;
  blocked: boolean;
  pending: boolean;
  append: (text: string) => void;
}
export function Excerpt({
  sources,
  credit,
  recipient,
  limit,
  initial = '',
  close,
  accept,
  work,
}: {
  work?: WorkReturn;
  sources: Source[];
  credit?: string;
  recipient: string;
  limit: number;
  initial?: string;
  close: () => void;
  accept: (text: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [id, select] = useState(sources.find((s) => !s.task)?.id ?? '');
  const [include, toggle] = useState(true);
  const source = sources.find((s) => s.id === id);
  const [excerpt, set] = useState(initial);
  const readSelection = () => {
    const input = ref.current;
    if (input) set(input.value.slice(input.selectionStart, input.selectionEnd));
  };
  const output = credit && !work && include && excerpt ? credit + '\n' + excerpt : excerpt;
  const valid = source && excerpt.trim() && source.text.includes(excerpt) && output.length <= limit;
  const action = credit ? tr("带给负责人") : tr("插入讨论草稿");
  return (
    <Panel title={work?.newTask ? tr("用这段建议开始修改") : work ? tr("带回复核意见") : credit ? tr("选段带给负责人") : tr("引用主对话")} close={close}>
      <div className="flex items-center gap-2 text-xs text-ink-secondary">
        {credit ? (
          <span className="truncate">{source?.name}</span>
        ) : (
          <select
            className={selectStyle + ' flex-1'}
            aria-label={tr("选择主对话消息或任务")}
            value={id}
            onChange={(e) => {
              const next = sources.find((s) => s.id === e.target.value);
              select(e.target.value);
              set(next?.task ? next.text : '');
            }}
          >
            <option value="" disabled>
              {tr("选择主对话消息或任务")}
            </option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.task ? s.name : s.name + ' · ' + s.text.slice(0, 50)}
              </option>
            ))}
          </select>
        )}
        {!work && (
          <>
            <ArrowRight size={14} className="shrink-0" />
            <strong className="truncate max-w-[48%] text-ink">{recipient}</strong>
          </>
        )}
      </div>
      {source ? (
        <>
          {source.task ? (
            <p className="text-xs text-ink-secondary">{tr("只引用任务标题、状态和运行号，不附带日志。")}</p>
          ) : (
            <label className="text-xs text-ink-secondary">
              {tr("在原文中选取一段，或按 ⌘ / Ctrl + A 全选")}
              <textarea
                key={id}
                ref={ref}
                readOnly
                disabled={work?.pending}
                aria-label={tr("引用原文")}
                value={source.text}
                className="mt-2 w-full resize-none h-[19vh] rounded-lg border border-line p-3 text-ink bg-canvas leading-relaxed"
                onSelect={readSelection}
                onMouseUp={readSelection}
                onKeyUp={readSelection}
              />
            </label>
          )}
          {credit && !work && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={include} onChange={(e) => toggle(e.target.checked)} />
              {tr("附上成员、模型和原项目名称")}
            </label>
          )}
          <div className="text-xs">
            <div className="flex items-center justify-between text-ink-secondary">
              <span>{work?.newTask ? tr("新工作草稿") : tr("将追加的文字")}</span>
              <span className={output.length > limit ? 'text-err' : ''}>
                {output.length} / {limit}
              </span>
            </div>
            <p
              data-excerpt=""
              className="mt-1.5 max-h-[14vh] overflow-auto bg-hover rounded-lg p-2.5 whitespace-pre-wrap break-all select-text"
            >
              {output || tr("尚未选取文字")}
            </p>
          </div>
          <p className="text-xs text-ink-secondary">{work?.newTask ? tr("只复制以上文字。不会带入讨论记录或附件，也不会自动执行。") : tr("只追加以上文字，不带附件。确认后仍需手动发送。")}</p>
          {work?.info}
          <div className="flex items-center gap-2 flex-wrap">
            {!source.task && (
              <Button
                size="sm"
                variant="ghost"
                disabled={work?.pending}
                onClick={() => {
                  ref.current?.focus();
                  ref.current?.select();
                  set(source.text);
                }}
              >
                {tr("选取全文")}
              </Button>
            )}
            {(!work || work.newTask) && (
              <Button className="ml-auto" onClick={close}>
                {tr("取消")}
              </Button>
            )}
            {!work?.newTask && <Button
              className={work ? 'ml-auto' : ''}
              variant={work ? 'secondary' : 'primary'}
              title={recipient}
              disabled={!valid || work?.pending}
              onClick={() => {
                if (valid) accept(output);
              }}
            >
              {action}
            </Button>}
            {work && (
              <Button
                variant="primary"
                className="max-w-full"
                disabled={!valid || work.pending || work.blocked}
                onClick={() => {
                  if (valid) work.append(output);
                }}
              >
                <span className="truncate">{work.pending ? tr("正在核对…") : work.label}</span>
              </Button>
            )}
          </div>
        </>
      ) : (
        <p>{sources.length ? tr("请选择要引用的内容。") : tr("暂无可引用的主对话消息或任务。")}</p>
      )}
    </Panel>
  );
}
