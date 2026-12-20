import { WindowsGit } from './WindowsGit';
import { isWindows } from '../shared/platform';
import { useEffect, useState } from 'react';
import { FolderOpen, FolderPlus, Loader2, X } from 'lucide-react';
import type { CreateProjectInput } from '../shared/types';
import { Button } from './ui/Button';

interface NewProjectModalProps {
  open: boolean;
  defaultProjectsDir?: string;
  onClose: () => void;
  onPickFolder: () => Promise<string | null>;
  onSubmit: (input: CreateProjectInput) => Promise<void>;
}

export function NewProjectModal({
  open,
  defaultProjectsDir,
  onClose,
  onPickFolder,
  onSubmit,
}: NewProjectModalProps) {
  const [name, setName] = useState('');
  const [existingDir, setExistingDir] = useState('');
  const [context, setContext] = useState('');
  const [gitAvailable, setGitAvailable] = useState(!isWindows || !window.agentHub?.windowsGit);
  const [initGit, setInitGit] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pickRepo = async () => {
    const dir = await onPickFolder();
    if (!dir) return;
    setExistingDir(dir);
    setInitGit(false);
    if (!name.trim()) {
      const folderName = dir.split(/[\\/]/).filter(Boolean).pop() ?? '';
      setName(folderName);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('请填写项目名称');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onSubmit({
        name: trimmedName,
        existingDir: existingDir.trim() || undefined,
        context: context.trim() || undefined,
        initGit: gitAvailable && initGit,
      });
      setName('');
      setExistingDir('');
      setContext('');
      setInitGit(true);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const previewPath = existingDir.trim()
    ? existingDir.trim()
    : `${defaultProjectsDir ?? '~/AgentHub/projects'}${isWindows ? '\\' : '/'}${name.trim() || '<项目名>'}`;

  return (
    <div className="app-no-drag fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="app-no-drag absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="app-no-drag relative w-full max-w-[540px] elevated-panel rounded-2xl border border-line overflow-hidden animate-fade-up"
      >
        <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-hover flex items-center justify-center text-ink-secondary">
              <FolderPlus className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-ink">新建 / 导入项目</h3>
              <p className="text-[11.5px] text-ink-muted">设置本地目录与项目上下文，所有 agent 都会共同遵守</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Project Name */}
          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-ink">
              项目名称 <span className="text-err">*</span>
            </span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
              placeholder="例如：个人作品集 / ai-notes"
              className="w-full h-9 px-3 rounded-lg bg-canvas border border-line text-[13px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
            />
          </label>

          {/* Local Repo Directory */}
          <div className="space-y-1.5">
            <span className="text-[12.5px] font-medium text-ink block">本地仓库目录（可选）</span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={existingDir}
                onChange={(e) => { setExistingDir(e.target.value); setInitGit(!e.target.value.trim()); }}
                placeholder="留空则自动新建到默认项目目录下"
                className="flex-1 h-9 px-3 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink placeholder:text-ink-muted placeholder:font-sans focus:outline-none focus:border-line-strong"
              />
              <Button type="button" variant="secondary" size="md" onClick={() => void pickRepo()}>
                <FolderOpen className="w-3.5 h-3.5" />
                选择…
              </Button>
            </div>
            <p className="m-0 text-[11px] font-mono text-ink-muted truncate" title={previewPath}>
              目标位置：{previewPath}
            </p>
          </div>

          {/* Context -> PROJECT.md */}
          <label className="block space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-ink">{existingDir.trim() ? '项目备注（仅存本机）' : '项目上下文（写入 PROJECT.md）'}</span>
              <span className="text-[11px] text-ink-muted">会提供给参与任务的团队成员</span>
            </div>
            <textarea
              rows={4}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder={'写清楚项目目标、技术栈、目录规范、注意事项等。\n例如：React + TypeScript + FastAPI，接口放在 server/routes，UI 使用浅/深双主题。'}
              className="w-full p-3 rounded-lg bg-canvas border border-line text-[12.5px] leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong resize-y"
            />
          </label>

          <WindowsGit onStatus={setGitAvailable} />
          <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={gitAvailable && initGit}
              disabled={!gitAvailable}
              onChange={(e) => setInitGit(e.target.checked)}
              className="w-4 h-4 accent-current"
            />
            <span>{existingDir.trim() ? '非 Git 目录初始化 Git 并提交所有未忽略文件' : '初始化 Git，支持并行工作'}</span>
          </label>

          {error ? <p className="m-0 text-[12px] text-err">{error}</p> : null}
        </div>

        <div className="px-5 py-3.5 border-t border-line bg-canvas flex items-center justify-end gap-2">
          <span className="mr-auto text-[11.5px] text-ink-muted truncate">
            创建后可在右上角「团队」选成员、Lead 与总结
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={submitting || !name.trim()}>
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            创建并进入项目
          </Button>
        </div>
      </form>
    </div>
  );
}
