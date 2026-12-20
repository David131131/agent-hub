import { PanelsTopLeft, FolderOpen, GitBranch, Square } from 'lucide-react';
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
  projects: '项目与历史',
  accounts: '账号与工具',
  config: '路由与配置',
};

interface TitleBarProps {
  team?: React.ReactNode;
  onPreview?:()=>void;
  activeTab: NavTab;
  project: ProjectEntry | null;
  projectActivity: ProjectActivity;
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
  isMock,
  isRunning,
  onStopRun,
  onOpenProjects,
}: TitleBarProps) {
  return (
    <header className="app-drag h-12 shrink-0 border-b border-line bg-canvas/90 backdrop-blur px-5 flex items-center gap-3 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <h1 className="text-[13px] font-semibold text-ink tracking-[-0.01em] whitespace-nowrap">
          {TAB_TITLES[activeTab]}
        </h1>
        {project ? (
          <>
            <span className="text-line-strong">/</span>
            <button
              onClick={onOpenProjects}
              className="app-no-drag inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-ink-secondary hover:text-ink hover:bg-hover transition-colors truncate max-w-[260px] cursor-pointer"
              title={project.path}
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0 text-ink-muted" />
              <span className="truncate font-medium">{project.name}</span>
            </button>
            {projectActivity !== 'idle' ? (
              <span
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap"
                style={{ color: 'var(--agent-gemini)', backgroundColor: 'var(--agent-gemini-soft)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full animate-pulse-dot" style={{ backgroundColor: 'var(--agent-gemini)' }} />
                {ACTIVITY_LABEL[projectActivity]}
              </span>
            ) : null}
            {project.isGit ? (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] text-ink-muted bg-hover whitespace-nowrap"
                title={project.isClean ? '工作区干净，可执行 worktree 并行隔离' : '有未提交改动，直接执行前将单独确认'}
              >
                <GitBranch className="w-3 h-3" />
                {project.isClean ? '并行 worktree' : '有未提交改动'}
              </span>
            ) : (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] text-warn bg-warn-soft whitespace-nowrap">
                非 Git 目录（串行）
              </span>
            )}
          </>
        ) : null}
      </div>

      <div className="ml-auto flex items-center gap-2">
        {onPreview&&<Button size="sm" onClick={onPreview} title="预览项目和生成的图片 · /preview" className="whitespace-nowrap"><PanelsTopLeft size={14}/>预览</Button>}
        {team}
        {isMock ? (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium uppercase tracking-[0.04em]"
            style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
            title="当前运行在浏览器预览模式，使用内置 Mock 数据演示完整流程；在 Electron 中会自动连接本机 src/core。"
          >
            Demo Preview
          </span>
        ) : null}
        {isRunning ? (
          <Button variant="danger" size="sm" title={`仅停止当前项目「${project?.name}」`} onClick={onStopRun}>
            <Square className="w-3 h-3 fill-current" />
            {projectActivity === 'thinking' || projectActivity === 'meeting' ? '停止对话' : projectActivity === 'reviewing' ? '停止总结' : '停止执行'}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
