import { tr } from '../i18n/index.js';
import { PanelsTopLeft, FolderOpen, GitBranch, Square, GitPullRequest, ListOrdered } from 'lucide-react';
import type { NavTab, ProjectActivity, ProjectEntry } from '../shared/types';
import { useWorkbench } from './workbench';
import { Files, PanelRight } from 'lucide-react';
import { Button } from './ui/Button';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  get thinking() { return tr("思考中"); },
  get meeting() { return tr("讨论中"); },
  get running() { return tr("工作中"); },
  get reviewing() { return tr("总结中"); },
};

const TAB_TITLES: Record<NavTab, string> = {
  get chat() { return tr("对话与计划"); },
  get board() { return tr("任务看板"); },
  get deliverables() { return tr("成果中心"); },
  get projects() { return tr("项目与历史"); },
  get accounts() { return tr("账号与工具"); },
  get config() { return tr("路由与配置"); },
};

interface TitleBarProps {
  team?: React.ReactNode;
  hasResult?: boolean;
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
  hasResult,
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
  const shell=useWorkbench();
  const unified=shell && project && activeTab==='chat';
  const target = unified ? shell.target : null;
  const live = target?.live || (target?.kind==='lead' && projectActivity!=='idle');
  const result = target?.kind==='work' ? !!target.runId : target?.kind==='lead' && (hasResult ?? true);
  // Leave the inspector accessible without suggesting a result for an empty
  // conversation, a read-only discussion, or a session that hasn't run.
  const action = live ? tr("看进度") : result ? tr("看结果") : '';
  const gitState = project?.gitState;
  const detail = gitState==='unchecked' ? tr("尚未检查 Git 状态")
    : gitState==='checking' ? tr("正在检查 Git 状态")
    : gitState==='unavailable' ? tr("暂时无法读取 Git 状态")
    : !project?.isGit
    ? tr("非 Git 目录，任务将依次执行")
    : project.isClean
      ? tr("工作区干净，可并行执行")
      : tr("有未提交改动，执行前会请求确认");
  const ProjectIcon = gitState ? FolderOpen : !project?.isGit ? ListOrdered : project.isClean ? GitBranch : GitPullRequest;
  return (
    <header className="app-drag h-11 shrink-0 bg-canvas px-2 min-[1100px]:px-4 flex items-center gap-1 min-[1100px]:gap-2 select-none">
      {shell && unified ? <>
        <div ref={shell.setHead} data-session-title="" className="app-no-drag min-w-0 flex flex-1 gap-1.5 items-center text-xs"/>
        <div ref={shell.setPicker} className="app-no-drag shrink-0 empty:hidden"/>
        <button aria-label={detail} title={detail} onClick={onOpenProjects}
          className={'app-no-drag cursor-pointer shrink-0 '+ (!gitState && project.isGit && project.isClean ? 'text-ink-muted' : 'text-warn')}>
          <ProjectIcon size={14}/>
        </button>
        {helpLabel && <button type="button" onClick={onRequest}
          className={'app-no-drag cursor-pointer shrink-0 text-[11px] font-medium rounded-full px-2 py-1 '+helpTone}>
          {helpLabel}</button>}
        {shell.target?.kind==='lead' && !helpLabel && projectActivity!=='idle' &&
          <span role="status" className="text-activity text-xs">{ACTIVITY_LABEL[projectActivity]}</span>}
      </> : <div className="flex items-center gap-2 min-w-0">
        <h1 className="text-[13px] font-semibold text-ink tracking-[-0.01em] whitespace-nowrap">
          {shell && activeTab==='board' ? tr("总览") : shell && activeTab==='chat' ? tr("工作台") : TAB_TITLES[activeTab]}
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
              className={'app-no-drag shrink-0 ' + (!gitState && project.isGit && project.isClean ? 'text-ink-muted' : 'text-warn')}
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
      </div>}

      <div className="app-no-drag ml-auto shrink-0 flex items-center gap-0.5">
        {unified && shell.editor && <Button size="sm" variant="ghost"
          className={'relative '+(shell.editor.visible?'bg-active':'')}
          title={tr("项目文件 · 快速打开 ⌘/Ctrl P")} aria-label={tr("项目文件")} aria-expanded={shell.editor.visible}
          onClick={()=>shell.editor!.visible ? shell.editor!.hide() : shell.editor!.open()}>
          <Files size={14}/><span className="hidden min-[1100px]:inline">{tr("文件")}</span>
          {shell.editor.dirty && <span aria-label={tr("有文件尚未保存")} className="absolute size-1.5 rounded-full bg-activity top-1 right-0"/>}
        </Button>}
        {target && shell?.onInspect && <Button size="sm" variant="ghost"
          key={JSON.stringify([target.dir,target.kind,target.id,target.runId,target.head])}
          aria-label={tr("检查")} title={shell.inspectOpen ? tr("收起检查栏") : action || tr("检查")}
          className={shell.inspectOpen ? 'bg-active' : action ? 'text-activity' : undefined}
          aria-expanded={!!shell.inspectOpen} onClick={()=>shell.onInspect?.(target)}>
          <PanelRight size={14}/>{action}</Button>}
        {onPreview && (!unified || !shell?.onInspect || !shell.target) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onPreview}
            title={tr("预览项目和生成的图片 · /preview")}
            className="whitespace-nowrap"
          >
            <PanelsTopLeft size={14} />
            {tr("预览")}
          </Button>
        )}
        {team}
        {isMock ? (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-medium uppercase tracking-[0.04em]"
            style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
            title={tr("当前运行在浏览器预览模式，使用内置 Mock 数据演示完整流程；在 Electron 中会自动连接本机 src/core。")}
          >
            {tr("演示")}
          </span>
        ) : null}
        {isRunning && (!unified || shell?.target?.kind==='lead') ? (
          <Button
            variant="danger"
            className="ml-2 whitespace-nowrap"
            size="sm"
            title={tr("只停止「{0}」的主任务，独立咨询会继续", project?.name)}
            onClick={onStopRun}
          >
            <Square className="w-3 h-3 fill-current" />
            {projectActivity === 'thinking' || projectActivity === 'meeting'
              ? tr("停止主对话")
              : projectActivity === 'reviewing'
                ? tr("停止总结")
                : tr("停止执行")}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
