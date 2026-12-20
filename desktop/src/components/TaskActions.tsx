import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Pause, Play, RotateCw, Square } from 'lucide-react';
import { agentMeta, type TaskAction, type TaskCommand, type TaskControlState } from '../shared/types';
import { Button } from './ui/Button';
import { useUsage } from './UsageControls';

const labels = {
  pause: '暂停', resume: '继续', retry: '重试', handoff: '换人', stop: '停止此项',
};
const icons = { pause: Pause, resume: Play, retry: RotateCw, handoff: ArrowRightLeft, stop: Square };
const help = {
  pause: '会结束当前调用并保留隔离副本。继续时会重新调用同一成员，之前的用量仍会计入。',
  resume: '从隔离副本继续，将重新调用当前成员。',
  retry: '请确认问题已经解决。重试会再次调用当前成员。',
  stop: '此项会停止，依赖它的任务将跳过。其他独立任务可以继续。',
  handoff: '当前调用结束后，新成员将收到任务和相关上下文，并可访问隔离副本。交接会产生新的调用。',
};

interface Props {
  title: string;
  control: TaskControlState;
  dispatch: (command: TaskCommand) => Promise<void>;
  accounts: () => void;
  extrasOnly?: boolean;
}

export function TaskActions({ title, control, dispatch, accounts, extrasOnly }: Props) {
  const usage = useUsage();
  const [confirm, setConfirm] = useState<TaskAction>();
  const [target, select] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const { token, actions, runId, taskId, targets, issue } = control;
  const to = targets.find(t => t.agent === target);
  useEffect(() => {
    const el = dialog.current;
    if (!confirm || !el) return;
    el.showModal();
    return () => el.close();
  }, [confirm]);

  const submit = async (action: TaskAction) => {
    if (sending || (action === 'handoff' && !to)) return;
    setSending(true);
    setError('');
    try {
      await dispatch({ runId, taskId, token, action, ...(action === 'handoff' ? { agent: to!.agent } : {}) });
      setConfirm(undefined);
    } catch (err) {
      setSending(false);
      setError((err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    }
  };
  if (!actions.length) return null;
  const problem = error && <p role="alert" className="w-full text-xs text-err break-words">{error}</p>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label={title + ' 操作'}>
      {issue?.kind === 'budget' && usage && <Button size="sm" onClick={usage.show}>调整预算</Button>}
      {issue && ['login', 'offline', 'quota'].includes(issue.kind) && <Button size="sm" onClick={accounts}>检查账号</Button>}
      {(['resume', 'retry', 'pause', 'handoff', 'stop'] as const).map(action => {
        if (!actions.includes(action) || (extrasOnly && action !== 'handoff')) return null;
        const Icon = icons[action];
        const immediate = action === 'resume' || action === 'retry';
        return <Button key={action} size="sm" variant={immediate ? 'secondary' : 'ghost'} title={help[action]}
          disabled={sending} onClick={() => {
            setError('');
            select('');
            if (immediate) void submit(action);
            else setConfirm(action);
          }}>
          <Icon size={12} />{labels[action]}
        </Button>;
      })}
      {confirm ? (
        <dialog ref={dialog} aria-label={labels[confirm]} onCancel={() => setConfirm(undefined)}
          className="app-no-drag m-auto w-[410px] rounded-2xl border border-line shadow-xl text-ink bg-surface p-5 backdrop:bg-black/25">
          <h2 className="text-[15px] font-semibold">{labels[confirm]} · {title}</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">{help[confirm]}</p>
          {confirm === 'handoff' && (
            <label className="mt-4 block text-xs">
              接替 {agentMeta(control.agent).shortName} 的成员
              <select className="mt-2 block w-full rounded-lg border border-line bg-surface p-2 text-[13px]" value={target}
                onChange={event => select(event.target.value)}>
                <option value="">请选择接收方</option>
                {targets.map(t => <option key={t.agent} value={t.agent}>
                  {[agentMeta(t.agent).shortName, t.model, t.service].filter(Boolean).join(' · ')}
                </option>)}
              </select>
              {to && <span className="mt-2 block text-ink-secondary break-all">
                {agentMeta(to.agent).name} · {to.model || '使用成员默认模型'}{to.service && ' · ' + to.service}
              </span>}
            </label>
          )}
          {problem}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(undefined)}>取消</Button>
            <Button variant={confirm === 'stop' ? 'danger' : 'primary'} disabled={sending || (confirm === 'handoff' && !to)}
              onClick={() => void submit(confirm)}>
              {confirm === 'handoff' ? '确认交接' : '确认' + labels[confirm]}
            </Button>
          </div>
        </dialog>
      ) : problem}
    </div>
  );
}
