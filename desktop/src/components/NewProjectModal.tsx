import { tr } from '../i18n/index.js';
import { WindowsGit } from './WindowsGit';
import { isWindows } from '../shared/platform';
import { useEffect, useRef, useState } from 'react';
import { FolderOpen, FolderPlus, Loader2, Sprout, X } from 'lucide-react';
import { starterMessage } from './gettingStarted/state';
import { importLeads, type ImportChoice } from '../shared/importLead';
import { agentMeta, supportsRole, type AgentId, type AgentSnapshot, type CreateProjectInput, type HubConfig } from '../shared/types';
import { Button } from './ui/Button';
import { ProjectTeamChoice, projectMembers, selectedTeam, type TeamChoice, type ProjectTeam } from './ProjectTeamChoice';

interface CreatedDirectory {
  createdDir: string;
  message: string;
}

interface NewProjectModalProps {
  gitAvailable?: boolean | 'checking';
  statuses?: AgentSnapshot[];
  defaults?: HubConfig;
  verifiedAgent?: AgentId;
  firstProject?: boolean;
  onSample?: (verified?: AgentId) => Promise<void>;
  onManageAgents?: () => void;
  open: boolean;
  defaultProjectsDir?: string;
  onClose: () => void;
  onPickFolder: () => Promise<string | null>;
  onSubmit: (input: CreateProjectInput, team?: ProjectTeam, fallback?: ImportChoice) => Promise<void | CreatedDirectory>;
}

export function NewProjectModal({
  open,
  defaultProjectsDir,
  gitAvailable,
  statuses,
  defaults,
  verifiedAgent,
  firstProject,
  onSample,
  onManageAgents,
  onClose,
  onPickFolder,
  onSubmit,
}: NewProjectModalProps) {
  const [choice, setChoice] = useState<TeamChoice>();
  const chosen = useRef(false);
  const options = projectMembers(statuses ?? [], verifiedAgent);
  const [customName, setName] = useState<string>();
  const [preference, setPreference] = useState<AgentId | ''>();
  const [existingDir, setExistingDir] = useState('');
  const name = customName ?? existingDir.trim().split(/[\\/]/).filter(Boolean).pop() ?? '';
  const [context, setContext] = useState('');
  const [windowsGit, setWindowsGit] = useState<boolean>();
  const hasGit = windowsGit ?? gitAvailable ?? (!isWindows || !window.agentHub?.windowsGit);
  const checkingGit = hasGit === 'checking';
  const [created, setCreated] = useState<CreatedDirectory & { name: string; team?: ProjectTeam }>();
  const inFlight = useRef(false);
  const [initGit, setInitGit] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      chosen.current = false;
      setChoice(undefined);
      setWindowsGit(undefined);
      setPreference(undefined);
      setCreated(undefined);
      setError('');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !inFlight.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    const id = options.verified;
    if (!open || !firstProject || !id || chosen.current || existingDir || !supportsRole(id, 'lead')) return;
    chosen.current = true;
    setChoice({source:'verified',members:[id],lead:id});
  }, [firstProject, open, existingDir, options.verified]);

  if (!open) return null;

  const sample = async () => {
    if (inFlight.current || !onSample) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      // Carry only the selected first-project suggestion. Applying it is a
      // separate action on the sample, never a change to the global team.
      await onSample(firstProject && choice?.source === 'verified' ? team?.lead : undefined);
    }
    catch (err) { setError(starterMessage(err)); }
    finally { inFlight.current=false; setSubmitting(false); }
  };

  const dismiss = () => {
    if (!inFlight.current) onClose();
  };
  const importing = !!existingDir.trim();
  const leads = importing ? importLeads(defaults, statuses ?? []) : [];
  const fallback = preference === undefined ? leads[0] : preference && leads.includes(preference) ? preference : undefined;
  const team = importing ? undefined : selectedTeam(choice, options);
  const invalidTeam = !importing && !!choice && !team;

  const pickRepo = async () => {
    const dir = await onPickFolder();
    if (!dir) return;
    setChoice(undefined);
    setPreference(undefined);
    setExistingDir(dir);
    setInitGit(false);
  };

  const submit = async (input: CreateProjectInput, selected?: ProjectTeam) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const result = defaults && fallback && input.existingDir && !created
        ? await onSubmit(input, undefined, {from: defaults.lead, lead: fallback})
        : await onSubmit(input, selected);
      if (result) {
        // Only a fresh creation can explicitly report partial success. Never infer a path from an error.
        if (input.existingDir || !input.initGit || !result.createdDir.trim()) {
          setError(result.message || tr("项目未能打开，请核对目录后重试。"));
          return;
        }
        setCreated({ ...result, name: input.name, team: selected });
        return;
      }
      setName(undefined);
      setExistingDir('');
      setContext('');
      setInitGit(true);
      setCreated(undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("操作失败，请核对后重试。"));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (created || invalidTeam || (checkingGit && initGit)) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(tr("请填写项目名称"));
      return;
    }
    void submit({
      name: trimmedName,
      existingDir: existingDir.trim() || undefined,
      context: context.trim() || undefined,
      initGit: hasGit === true && initGit,
    }, team);
  };

  const previewPath = existingDir.trim()
    ? existingDir.trim()
    : `${defaultProjectsDir ?? '~/AgentHub/projects'}${isWindows ? '\\' : '/'}${name.trim() || tr("<项目名>")}`;

  return (
    <div className="app-no-drag fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="app-no-drag absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={dismiss} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label={tr("新建 / 导入项目")}
        onSubmit={handleSubmit}
        className="app-no-drag relative w-full max-w-[560px] max-h-[calc(100dvh-2rem)] flex flex-col elevated-panel rounded-2xl border border-line overflow-hidden animate-fade-up"
      >
        <div className="px-5 py-3 shrink-0 border-b border-line flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-hover flex items-center justify-center text-ink-secondary">
              <FolderPlus className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-ink">{tr("新建 / 导入项目")}</h3>
              <p className="text-[11.5px] text-ink-muted">{tr("设置本地目录与项目上下文，所有 agent 都会共同遵守")}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={dismiss}
            aria-label={tr("关闭弹窗")}
            className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {created ? (
          <div className="min-h-0 overflow-y-auto p-5 space-y-3 text-[13px] leading-relaxed text-ink-secondary [overflow-wrap:anywhere]">
            <h4 role="alert" className="font-medium text-warn">{tr("目录已创建，Git 初始化失败")}</h4>
            <p>{created.message}</p>
            <p className="p-3 bg-hover rounded-xl font-mono text-xs text-ink">{created.createdDir}</p>
            <p>{tr("要跳过 Git，继续使用上面的目录吗？已有的 PROJECT.md 和你添加的文件会保留。取消也会保留目录。")}</p>
          </div>
        ) : (
          <fieldset disabled={submitting} className="min-h-0 min-w-0 overflow-y-auto px-5 py-4 space-y-3">
            {onSample && !importing && !name && !context && <div className="flex gap-3 items-center bg-hover px-3 py-2.5 rounded-xl">
              <Sprout size={17} aria-hidden="true" className="text-ok shrink-0"/>
              <p className="text-xs text-ink-secondary leading-5 flex-1">{tr("还没有项目？在自选位置新建一份专注花园，使用默认团队，可离线体验。")}</p>
              <Button type="button" size="sm" data-new-project-sample="" onClick={()=>void sample()}>
                {tr("创建示例项目")}
              </Button>
            </div>}
            {/* Project Name */}
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-ink">
                {tr("项目名称 ")}<span className="text-err">*</span>
              </span>
              <input
                type="text"
                autoFocus
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                }}
                placeholder={tr("例如：个人作品集 / ai-notes")}
                className="w-full h-9 px-3 rounded-lg bg-canvas border border-line text-[13px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
              />
            </label>

            {/* Local Repo Directory */}
            <div className="space-y-1.5">
              <span className="text-[12.5px] font-medium text-ink block">{tr("本地仓库目录（可选）")}</span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={existingDir}
                  onChange={(e) => {
                    if (e.target.value.trim()) setChoice(undefined);
                    setPreference(undefined);
                    setExistingDir(e.target.value);
                    setInitGit(!e.target.value.trim());
                  }}
                  placeholder={tr("留空则自动新建到默认项目目录下")}
                  className="min-w-0 flex-1 h-9 px-3 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink placeholder:text-ink-muted placeholder:font-sans focus:outline-none focus:border-line-strong"
                />
                <Button type="button" variant="secondary" size="md" onClick={() => void pickRepo()}>
                  <FolderOpen className="w-3.5 h-3.5" />
                  {tr("选择…")}
                </Button>
              </div>
              <p className="m-0 text-[11px] font-mono text-ink-muted truncate" title={previewPath}>
                {tr("目标位置：")}{previewPath}
              </p>
            </div>

            {/* Context -> PROJECT.md */}
            <label className="block space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-ink">{existingDir.trim() ? tr("项目备注（仅存本机）") : tr("项目上下文（写入 PROJECT.md）")}</span>
                <span className="text-[11px] text-ink-muted">{tr("会提供给参与任务的团队成员")}</span>
              </div>
              <textarea
                rows={3}
                value={context}
                onChange={(e) => setContext(e.target.value)}
                placeholder={tr("写清楚项目目标、技术栈、目录规范、注意事项等。\n例如：React + TypeScript + FastAPI，接口放在 server/routes，UI 使用浅/深双主题。")}
                className="w-full p-3 rounded-lg bg-canvas border border-line text-[12.5px] leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong resize-y"
              />
            </label>

            {importing ? (
              <div className="space-y-2 text-xs text-ink-secondary">
                <p>{tr("导入时保留项目原有团队，进入项目后可在「团队」中调整。")}</p>
                {!!leads.length && defaults && <label className="flex items-center gap-2 flex-wrap">
                  <span>{tr("默认负责人 ")}{agentMeta(defaults.lead).shortName}{tr(" 已关闭。未配置团队时")}</span>
                  <select aria-label={tr("导入时的备用负责人")} className="rounded-lg border border-line p-1.5 bg-canvas text-ink"
                    value={fallback ?? ''} onChange={e => setPreference(e.target.value as AgentId | '')}>
                    {leads.map(id => <option key={id} value={id}>{tr("由 ")}{agentMeta(id).shortName}{tr(" 负责")}</option>)}
                    <option value="">{tr("保留默认设置")}</option>
                  </select>
                </label>}
              </div>
            ) : statuses && (
              <ProjectTeamChoice options={options} choice={choice} onChange={next=>{chosen.current=true;setChoice(next);}} onManageAgents={onManageAgents} />
            )}

            <WindowsGit onStatus={setWindowsGit} />
            <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                aria-label={tr("初始化 Git")}
                checked={hasGit === true && initGit}
                disabled={hasGit !== true}
                onChange={(e) => setInitGit(e.target.checked)}
                className="w-4 h-4 accent-current"
              />
              <span>{existingDir.trim() ? tr("非 Git 目录初始化 Git 并提交所有未忽略文件") : tr("初始化 Git，支持并行工作")}</span>
            </label>
          </fieldset>
        )}
        {error && <p role="alert" className="px-5 pb-2 text-xs text-err [overflow-wrap:anywhere] max-h-20 overflow-y-auto">{error}</p>}

        <div className="px-5 py-3 shrink-0 border-t border-line bg-canvas flex items-center justify-end gap-2">
          {!created && (
            <span className="mr-auto text-[11.5px] text-ink-muted" role="status">
              {checkingGit ? tr("正在检测 Git…") : !hasGit ? tr("未检测到 Git，仍可继续，暂不支持隔离并行。") : tr("进入项目后可在「团队」调整成员和分工。")}
            </span>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={dismiss}>
            {tr("取消")}
          </Button>
          {created ? (
            <Button key="continue" type="button" variant="primary" size="sm" disabled={submitting}
              onClick={() => void submit({ name: created.name, existingDir: created.createdDir, initGit: false }, created.team)}>
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {tr("继续使用此目录")}
            </Button>
          ) : (
            <Button key="create" type="submit" variant="primary" size="sm"
              disabled={submitting || invalidTeam || !name.trim() || (checkingGit && initGit)}>
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {fallback ? tr("导入并确认备用负责人") : tr("创建并进入项目")}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
