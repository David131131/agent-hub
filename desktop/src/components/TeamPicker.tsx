import { useRef, useState } from 'react';
import { Check, UsersRound, X } from 'lucide-react';
import { AGENT_IDS, type AgentId, type AgentSnapshot, type ConfigSnapshot, type TeamSettings } from '../shared/types';
import { AGENT_META } from '../shared/routing';
import { AgentDot } from './ui/Icons';
import { Button } from './ui/Button';

export function projectSettings(snapshot: ConfigSnapshot): TeamSettings {
  const { lead, reviewer, enabledAgents, concurrency, parallelWorkers, compactContext, review } = snapshot.effective;
  return {
    lead,
    reviewer,
    enabledAgents,
    concurrency,
    parallelWorkers,
    compactContext,
    review,
    agents: snapshot.team?.agents,
  };
}

export function TeamPicker({
  snapshot,
  statuses,
  busy,
  save,
}: {
  snapshot: ConfigSnapshot;
  statuses: AgentSnapshot[];
  busy: boolean;
  save: (team: TeamSettings | null) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(() => projectSettings(snapshot));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const config = snapshot.effective;
  const apply = async (team: TeamSettings | null) => {
    setSaving(true);
    setError('');
    try {
      await save(team);
      dialog.current?.close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const toggle = (id: AgentId) => {
    const enabled = draft.enabledAgents.includes(id);
    const next = AGENT_IDS.filter((a) => (a === id ? !enabled : draft.enabledAgents.includes(a)));
    if (!next.length) return;
    setDraft({
      ...draft,
      enabledAgents: next as TeamSettings['enabledAgents'],
      lead: next.includes(draft.lead) ? draft.lead : next[0],
      reviewer: next.includes(draft.reviewer) ? draft.reviewer : next[0],
    });
  };
  return (
    <>
      <button
        className="app-no-drag flex items-center gap-1.5 rounded-lg bg-surface border border-line hover:border-line-strong text-xs px-2.5 h-7 whitespace-nowrap cursor-pointer"
        onClick={() => {
          setDraft(projectSettings(snapshot));
          setError('');
          dialog.current?.showModal();
        }}
      >
        <UsersRound size={14} /> 项目团队 <span className="text-ink-muted">·</span>
        <AgentDot agent={config.lead} size="xs" />
        {AGENT_META[config.lead].shortName} 负责
      </button>
      <dialog
        ref={dialog}
        aria-label="项目团队"
        className="app-no-drag m-auto w-[500px] max-h-[90vh] rounded-2xl p-5 text-ink text-[13px] bg-surface border border-line backdrop:bg-black/25 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-semibold">项目团队</h2>
          <button
            aria-label="关闭项目团队"
            onClick={() => dialog.current?.close()}
            className="p-1 hover:bg-hover rounded-md cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
        <p className="text-ink-muted text-xs mb-4">只在本机为当前项目保存。切换负责人会保留对话记录。</p>
        <fieldset disabled={busy || saving} className="space-y-4 disabled:opacity-65">
          <div className="grid grid-cols-3 gap-2">
            {AGENT_IDS.map((id) => {
              const selected = draft.enabledAgents.includes(id);
              const s = statuses.find((a) => a.id === id);
              return (
                <button
                  key={id}
                  aria-pressed={selected}
                  onClick={() => toggle(id)}
                  disabled={selected && draft.enabledAgents.length === 1}
                  className={
                    'text-left p-3 rounded-xl border cursor-pointer transition-colors ' +
                    (selected ? 'bg-canvas border-line-strong' : 'border-line opacity-60')
                  }
                >
                  <div className="flex items-center gap-1.5 font-medium mb-1">
                    <AgentDot agent={id} size="sm" />
                    {AGENT_META[id].shortName}
                    {selected && <Check size={14} className="ml-auto text-ok" />}
                  </div>
                  <div className="text-[11px] text-ink-muted truncate">
                    {!selected
                      ? '未启用'
                      : !s?.installed
                        ? '未安装'
                        : s.auth === 'missing'
                          ? '未登录'
                          : config.agents[id].model || 'CLI 默认模型'}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(['lead', 'reviewer'] as const).map((role) => (
              <label key={role} className="space-y-1.5">
                <span className="block text-xs text-ink-secondary">
                  {role === 'lead' ? '负责人 · Lead' : '交付总结'}
                </span>
                <select
                  value={role === 'reviewer' && !draft.review ? '' : draft[role]}
                  onChange={(e) => {
                    const value = e.target.value as AgentId;
                    setDraft({
                      ...draft,
                      [role]: value || draft.lead,
                      review: role === 'reviewer' ? !!value : draft.review,
                    });
                  }}
                  className="w-full bg-canvas border border-line rounded-lg p-2"
                >
                  {draft.enabledAgents.map((id) => (
                    <option key={id} value={id}>
                      {AGENT_META[id].name}
                    </option>
                  ))}
                  {role === 'reviewer' && <option value="">关闭模型总结</option>}
                </select>
              </label>
            ))}
          </div>
          <div className="rounded-xl border border-line divide-y divide-line px-3">
            <label className="flex items-center justify-between py-2.5">
              同时执行上限
              <select
                className="bg-hover rounded-md p-1"
                value={draft.concurrency}
                onChange={(e) => setDraft({ ...draft, concurrency: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n} 项
                  </option>
                ))}
              </select>
            </label>
            {(['parallelWorkers', 'compactContext'] as const).map((key) => (
              <label key={key} className="flex items-center gap-3 py-3">
                <span className="flex-1">
                  {key === 'parallelWorkers' ? '优先使用同模型子代理' : '精简上下文'}
                  <span className="block text-[11px] text-ink-muted mt-1">
                    {key === 'parallelWorkers'
                      ? '同批分给同一模型的任务独立运行，共用该账号额度。'
                      : '按依赖传递交接摘要，缩短历史和项目说明，保留完整日志。'}
                  </span>
                </span>
                <input
                  className="size-4"
                  type="checkbox"
                  checked={draft[key]}
                  onChange={() => setDraft({ ...draft, [key]: !draft[key] })}
                />
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-muted">额度不足时只向已启用成员交接。可在对话框下方调整具体模型和思考强度。</p>
        </fieldset>
        {busy && <p className="text-warn text-xs mt-2">当前任务结束后可修改团队。</p>}
        {error && (
          <p role="alert" className="text-err text-xs my-2">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-4">
          {snapshot.team && (
            <button
              disabled={busy || saving}
              onClick={() => void apply(null)}
              title="移除这个项目的本机团队和模型选择，重新使用配置文件"
              className="mr-auto text-xs text-ink-muted hover:text-ink cursor-pointer"
            >
              恢复跟随配置
            </button>
          )}
          <Button size="sm" variant="secondary" onClick={() => dialog.current?.close()}>
            取消
          </Button>
          <Button size="sm" variant="primary" disabled={busy || saving} onClick={() => void apply(draft)}>
            {saving ? '保存中…' : '保存团队'}
          </Button>
        </div>
      </dialog>
    </>
  );
}
