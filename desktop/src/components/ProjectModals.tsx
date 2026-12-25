import { tr } from '../i18n/index.js';
import { trash } from '../shared/platform';
import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Pencil, Trash2, X } from 'lucide-react';
import type { ProjectEntry, UpdateProjectInput } from '../shared/types';
import { Button } from './ui/Button';

export function EditProjectModal({
  project,
  onClose,
  onSave,
}: {
  project: ProjectEntry | null;
  onClose: () => void;
  onSave: (input: UpdateProjectInput) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [context, setContext] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (project) {
      setName(project.name);
      setContext(project.context ?? '');
      setError('');
    }
  }, [project]);

  useEffect(() => {
    if (!project) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [project, onClose]);

  if (!project) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(tr("项目名称不能为空"));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({ dir: project.path, name: trimmed, context });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="app-no-drag fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="app-no-drag absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <form
        onSubmit={(e) => void submit(e)}
        className="app-no-drag relative w-full max-w-[520px] elevated-panel rounded-2xl border border-line overflow-hidden animate-fade-up"
      >
        <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-hover flex items-center justify-center text-ink-secondary">
              <Pencil className="w-3.5 h-3.5" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-ink">{tr("编辑项目信息")}</h3>
              <p className="text-[11px] font-mono text-ink-muted truncate max-w-[360px]" title={project.path}>
                {project.path}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("关闭编辑弹窗")}
            className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-ink">{tr("显示名称")}</span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-canvas border border-line text-[13px] text-ink focus:outline-none focus:border-line-strong"
            />
            <span className="block text-[11px] text-ink-muted">{tr("仅修改界面显示名称，不会变动本地仓库目录路径。")}</span>
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-ink">{tr("本机备注（与仓库内规则共同使用）")}</span>
            <textarea
              rows={5}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder={tr("写下项目目标、技术栈与约定，所有 agent 执行前都会收到。")}
              className="w-full p-3 rounded-lg bg-canvas border border-line text-[12.5px] leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong resize-y"
            />
          </label>

          {error ? <p className="m-0 text-[12px] text-err">{error}</p> : null}
        </div>

        <div className="px-5 py-3.5 border-t border-line bg-canvas flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {tr("取消")}
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={saving || !name.trim()}>
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            {tr("保存修改")}
          </Button>
        </div>
      </form>
    </div>
  );
}

export function DeleteProjectModal({
  target,
  isWorking,
  onClose,
  onConfirm,
}: {
  target: { project: ProjectEntry; mode: 'remove' | 'trash' } | null;
  isWorking: boolean;
  onClose: () => void;
  onConfirm: (project: ProjectEntry, moveToTrash: boolean) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  const isTrash = target.mode === 'trash';

  const confirm = async () => {
    setSubmitting(true);
    setError('');
    try {
      await onConfirm(target.project, isTrash);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-no-drag fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="app-no-drag absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <div className="app-no-drag relative w-full max-w-[460px] elevated-panel rounded-2xl border border-line overflow-hidden animate-fade-up">
        <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center ${
                isTrash ? 'bg-err-soft text-err' : 'bg-hover text-ink-secondary'
              }`}
            >
              {isTrash ? <Trash2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            </div>
            <h3 className="text-[15px] font-semibold text-ink">
              {isTrash ? tr("将项目移至{0}", tr(trash)) : tr("从列表中移除项目")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("关闭确认弹窗")}
            className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-[13px] text-ink-secondary leading-relaxed">
          <p className="m-0">
            {isTrash
              ? tr("确定要将「{0}」的本地文件夹、对话记录、交付快照（含已固定）和项目记忆移至{1}吗？如需恢复，请在{2}中分别还原。", target.project.name, tr(trash), tr(trash))
              : tr("确定将「{0}」从 Agent Hub 列表中移除吗？本地文件夹、Git 历史、对话记录和项目记忆都会保留。", target.project.name)}
          </p>
          <div className="font-mono text-[11.5px] px-3 py-2 rounded-lg bg-canvas border border-line text-ink-muted break-all">
            {target.project.path}
          </div>
          {isWorking ? (
            <div className="rounded-lg px-3 py-2 text-[12px] bg-warn-soft text-warn">
              {tr("项目仍在运行，请等待结束或先停止任务。")}
            </div>
          ) : null}
          {error ? <p className="m-0 text-[12px] text-err">{error}</p> : null}
        </div>

        <div className="px-5 py-3.5 border-t border-line bg-canvas flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {tr("取消")}
          </Button>
          <Button
            type="button"
            variant={isTrash ? 'danger' : 'primary'}
            size="sm"
            disabled={submitting || isWorking}
            onClick={() => void confirm()}
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            {isTrash ? tr("确认移至{0}", tr(trash)) : tr("确认移除")}
          </Button>
        </div>
      </div>
    </div>
  );
}
