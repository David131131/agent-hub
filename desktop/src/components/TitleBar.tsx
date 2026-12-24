import { PanelsTopLeft, FolderOpen, GitBranch, Square, GitPullRequest, ListOrdered } from 'lucide-react';
import type { NavTab, ProjectActivity, ProjectEntry } from '../shared/types';
import { Button } from './ui/Button';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  thinking: '思考中',
  meeting: '讨论中',
  running: '工作中',
  reviewing: '总结中',
};

const TAB_TITLES: Record<NavTab, string> = {
  chat: '对话与计划',
  board: '任务看板',
  deliverables: '成果中心',
  projects: '项目与历史',
  accounts: '账号与工具',
  config: '路由与配置',
};

interface TitleBarProps {
  team?: React.ReactNode;
  onPreview?: () => void;
  activeTab: NavTab;
  project: ProjectEntry | null;
  projectActivity: ProjectActivity;
  helpLabel: string;
  helpTone?: string;
  onRequest: () => void;
  isMock: boolean;
  isRunning: boolean;
  onStopRun: () => void;
  onOpenProjects: () => void;
}

export function TitleBar({
  team,
  onPreview,
  activeTab,
  project,
  projectActivity,
  helpLabel,
  helpTone,
  onRequest,
  isMock,
  isRunning,
  onStopRun,
  onOpenProjects,
}: TitleBarProps) {
  const detail = !project?.isGit
    ? '非 Git 目录，任务将依次执行'
    : project.isClean
      ? '工作区干净，可并行执行'
      : '有未提交改动，执行前会请求确认';
  const ProjectIcon = !project?.isGit ? ListOrdered : project.isClean ? GitBranch : GitPullRequest;
  return (
    <header className="app-drag h-11 shrink-0 bg-canvas px-5 flex items-center gap-2 select-none">
      <div className="flex items-center gap-2 min-w-0">
        <h1 className="text-[13px] font-semibold text-ink tracking-[-0.01em] whitespace-nowrap">
          {TAB_TITLES[activeTab]}
        </h1>
        {project ? (
          <>
            <span className="text-ink-muted/60">/</span>
            <button
              onClick={onOpenProjects}
              className="app-no-drag inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-ink-secondary hover:text-ink hover:bg-hover transition-colors min-w-0 max-w-[min(25vw,300px)] cursor-pointer"
              title={project.path}
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0 text-ink-muted" />
              <span className="truncate font-medium">{project.name}</span>
            </button>
            <span
              aria-label={detail}
              role="img"
              title={detail}
              className={'app-no-drag shrink-0 ' + (project.isGit && project.isClean ? 'text-ink-muted' : 'text-warn')}
            >
              <ProjectIcon size={14} />
            </span>
            {helpLabel ? (
              <button type="button" onClick={onRequest} className={'app-no-drag cursor-pointer inline-flex items-center gap-1.5 rounded-full text-[11px] font-medium whitespace-nowrap px-2 py-1 '+helpTone}>
                <span className="size-1.5 rounded-full bg-current" />
                {helpLabel}
              </button>
            ) : projectActivity !== 'idle' ? (
              <span
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap"
                style={{ color: 'var(--status-active)', backgroundColor: 'var(--status-active-soft)' }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full animate-pulse-dot"
                  style={{ backgroundColor: 'var(--status-active)' }}
                />
                {ACTIVITY_LABEL[projectActivity]}
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="ml-auto shrink-0 flex items-center gap-0.5">
        {onPreview && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onPreview}
            title="预览项目和生成的图片 · /preview"
            className="whitespace-nowrap"
          >
            <PanelsTopLeft size={14} />
            预览
          </Button>
        )}
        {team}
        {isMock ? (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium uppercase tracking-[0.04em]"
            style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
            title="当前运行在浏览器预览模式，使用内置 Mock 数据演示完整流程；在 Electron 中会自动连接本机 src/core。"
          >
            演示
          </span>
        ) : null}
        {isRunning ? (
          <Button
            variant="danger"
            className="ml-2 whitespace-nowrap"
            size="sm"
            title={`只停止「${project?.name}」的主任务，独立咨询会继续`}
            onClick={onStopRun}
          >
            <Square className="w-3 h-3 fill-current" />
            {projectActivity === 'thinking' || projectActivity === 'meeting'
              ? '停止主对话'
              : projectActivity === 'reviewing'
                ? '停止总结'
                : '停止执行'}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
