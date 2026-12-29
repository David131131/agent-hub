import { tr, language } from '../i18n/index.js';
import { useState, type ReactNode } from 'react';
import { ChevronRight, FileCode2, GitBranch, Terminal } from 'lucide-react';
import type { LiveTaskRecord } from '../shared/types';
import { agentMeta } from '../shared/routing';
import { requestStatus, toneClass, type Card } from './assistance/displayState';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelHandoffCue } from './pixel/PixelStage';
import { shouldShowMascot, useMascotMode, visualStateForTaskStatus } from './pixel/registry';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { TaskActivity } from './TaskActivity';
import { activityDetails, controlWait, diagnostic, pendingRetry, quietAfterMs, silentFor, taskControl } from './taskProgress';

export type RenderTaskControls = (taskId: string) => ReactNode;

function retryLabel(times:number) {
  if (!times) return tr("重试前已停止");
  return times===1 ? tr("已自动重试 1 次") : tr("已自动重试 ") + times + tr(" 次");
}

interface Props {
  record: LiveTaskRecord;
  help?: Card;
  waiting?: string;
  compact?: boolean;
  now: number;
  onOpen: () => void;
  onLog: () => void;
  renderTaskControls?: RenderTaskControls;
}

function ActivityTrail({ details }: { details: ReturnType<typeof activityDetails> }) {
  const [open, setOpen] = useState(false);
  const { steps, files, live, toolSteps } = details;
  if (!steps.length && !files.length) return null;
  const fileLabel = live ? tr("观察到变化") : tr("变动文件");
  return (
    <details onToggle={e => setOpen(e.currentTarget.open)} className="group/trail min-w-0 text-[11px] text-ink-secondary">
      <summary className="flex items-center gap-1.5 cursor-pointer hover:text-ink list-none" title={tr("展开最近活动和文件")}>
        <ChevronRight size={12} className="shrink-0 group-open/trail:rotate-90" />
        <span className="shrink-0">{toolSteps.length ? (toolSteps.length===1 ? tr("近期工具记录 1 条") : tr("近期工具记录 {0} 条", toolSteps.length)) : tr("最近活动")}</span>
        {!!files.length && (
          <>
            <FileCode2 size={12} className="ml-1 shrink-0" />
            <span className="shrink-0">{files.length===1 ? tr("1 个文件") : files.length + tr(" 个文件")}</span>
            <span className="truncate font-mono text-ink-muted" title={files[0]}>{files[0]}</span>
          </>
        )}
      </summary>
      {open && <div className="mt-2 max-h-44 overflow-auto overscroll-contain rounded-lg bg-hover p-2 space-y-2">
        {!!files.length && (
          <div>
            <div className="font-medium text-ink">{fileLabel} · {files.length}</div>
            <ul className="mt-1 font-mono">{files.map(file => <li key={file}>{file}</li>)}</ul>
          </div>
        )}
        {!!steps.length && (
          <ol aria-label={tr("最近活动")} className="space-y-1">
            {steps.slice().reverse().map((step, i) => (
              <li key={steps.length - i} className="flex gap-2">
                <time className="text-ink-muted tabular-nums shrink-0">
                  {new Date(step.time).toLocaleTimeString(language(), { hour12: false })}
                </time>
                <span>{agentMeta(step.agent).shortName} · {tr(step.label)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>}
    </details>
  );
}

export function StudioTaskCard({ record: r, help, waiting, compact, now, onOpen, onLog, renderTaskControls }: Props) {
  const mode = useMascotMode();
  const details = activityDetails(r);
  const retry = pendingRetry(r);
  const control = taskControl(r);
  const phase = controlWait(r);
  const status = help && requestStatus(help);
  const silent = (silentFor(r, now, !!help) ?? 0) >= quietAfterMs;
  const working = !waiting && !silent && r.status === 'running';
  const handoff = r.handoffHistory?.at(-1);
  const pose = status ? status.tone === 'err' ? 'error' : 'thinking'
    : phase || retry || silent ? 'thinking' : visualStateForTaskStatus(r.status);
  const problem = !help && diagnostic(r);
  const action = help
    ? help.verification?.status === 'failed' ? help.verification.message : help.query.reason || help.query.question
    : phase ? control?.reason || problem
    : waiting || problem || (r.status === 'merging' ? r.mergeDetail : details.latest && tr(details.latest.label));
  const controls = renderTaskControls?.(r.task.id);
  return (
    <div
      data-studio-task={r.task.id}
      className={'surface-card min-w-0 rounded-xl [overflow-wrap:anywhere] ' + (compact ? 'px-3 py-2 space-y-1.5' : 'p-3.5 space-y-2')}
    >
      <button
        type="button"
        data-task={r.task.id}
        onClick={onOpen}
        title={help ? tr("处理请求 · ") + help.query.question : tr("查看日志 · ") + r.task.title}
        className="block w-full min-w-0 text-left space-y-1.5 rounded-md hover:bg-hover/70 cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          {shouldShowMascot(mode, !!help || details.live || r.status === 'merging') && (
            compact && working && handoff
              ? <PixelHandoffCue fromAgent={handoff.fromAgent} toAgent={handoff.toAgent} size={28} />
              : <AgentSprite agent={r.agent} state={pose} size={compact ? 38 : 34} seatedTyping={working} shadow />
          )}
          <span className="flex-1 min-w-0 space-y-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <AgentBadge agent={r.agent} pulse={working && mode === 'off'} />
              <span className="flex-1 min-w-8 font-mono text-[10.5px] truncate text-ink-muted">{r.task.id}</span>
              {status ? <span className={'text-[11px] rounded-md px-2 py-0.5 ' + toneClass[status.tone]}>{status.label}</span>
                : phase ? <span className="text-xs text-warn">{phase}</span>
                : retry ? <span className="text-xs text-warn">{tr("等待重试")}</span>
                : <TaskStatusPill status={r.status} />}
            </span>
            <span className="block text-[13px] font-medium text-ink leading-snug line-clamp-2">{r.task.title}</span>
          </span>
        </span>
        {action && (
          <span className={'block text-xs line-clamp-2 ' + (problem || status?.tone === 'err' ? 'text-err' : 'text-ink-secondary')}>
            {help ? tr("处理请求 → ") : !waiting && !problem && r.status !== 'merging' ? tr("最近 · ") : ''}{action}
          </span>
        )}
        {help && help.query.question !== action && <span className="block line-clamp-2 text-xs text-ink-secondary">{help.query.question}</span>}
        {!help && control?.phase === 'disabled' && (
          <span className="block text-[11px] text-ink-muted">{tr("控制不可用")}{control.reason && ' · ' + control.reason}</span>
        )}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
          {!compact && <TaskTypeBadge type={r.task.type} />}
          {!compact && !waiting && !!r.task.dependsOn.length && <span className="font-mono truncate">← {r.task.dependsOn.join(', ')}</span>}
          {!waiting && (details.live || r.durationMs !== undefined) && <TaskActivity record={r} now={now} />}
          {!help && <span className="ml-auto inline-flex gap-1 items-center"><Terminal size={12} />{tr("日志")}</span>}
        </span>
      </button>
      <ActivityTrail key={r.task.id} details={details} />
      {control?.issue && <p className="text-[11px] text-warn">
        {action !== control.issue.title && <span>{control.issue.title} · </span>}{control.issue.detail}
      </p>}
      {!retry && !!r.retries?.length && (
        <p className="text-[11px] text-ink-muted">
          {retryLabel(r.retries.filter(item=>item.started).length)}
        </p>
      )}
      {handoff && <p className="text-[11px] text-warn">{tr("接力 · ")}{r.handoffHistory!.map(h => agentMeta(h.fromAgent).shortName + ' → ' + agentMeta(h.toAgent).shortName).join(' · ')}</p>}
      {r.keptBranch ? (
        <div className="flex items-center gap-1.5 text-warn text-[11px]" title={r.keptBranch}>
          <GitBranch size={12} className="shrink-0" /><span className="truncate font-mono">{r.keptBranch}</span>
        </div>
      ) : r.mergeDetail && r.status === 'done' ? <div className="text-[11px] text-ok truncate">{r.mergeDetail}</div> : null}
      {/* Keep interactive content outside both the card button and disclosure. */}
      {(help || controls != null) && (
        <div className="flex flex-wrap items-center gap-2 text-xs border-t border-line pt-1.5 empty:hidden">
          {help && <button type="button" onClick={onLog} className="inline-flex gap-1 items-center text-ink-secondary cursor-pointer hover:text-ink">
            <Terminal size={12} />{tr("查看日志")}
          </button>}
          {controls}
        </div>
      )}
    </div>
  );
}
