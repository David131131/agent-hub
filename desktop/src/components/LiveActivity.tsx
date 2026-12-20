import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, GitMerge } from 'lucide-react';
import type { AgentId, HubConfig, WorkspaceState } from '../shared/types';
import { agentMeta, formatDuration } from '../shared/routing';
import {
  byTask,
  dependency,
  preferred,
  requestStatus,
  requestSummary,
  statusColor,
  taskGroups,
} from './assistance/displayState';
import { LogDrawer } from './LogDrawer';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelHandoffCue } from './pixel/PixelStage';
import { useMascotMode } from './pixel/registry';

export function Signal({ agent }: { agent: AgentId }) {
  return (
    <span className="work-signal" style={{ color: 'var(--agent-' + agentMeta(agent).color + ')' }} aria-hidden>
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function LiveActivity({
  state,
  config,
  openBoard,
  onRequest,
}: {
  state: WorkspaceState;
  config: HubConfig;
  openBoard?: () => void;
  onRequest: (id: string) => void;
}) {
  const mascotMode = useMascotMode();
  const [now, setNow] = useState(Date.now);
  const [selected, setSelected] = useState('');
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { activity, phase, messages, liveTasks, jobStartedAt } = state;
  const execution = (activity === 'running' && phase !== '检查工作区') || activity === 'reviewing';
  const tasks = execution ? liveTasks : [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const pending = state.requests ?? [];
  const requests = byTask(pending, state.runId);
  const groups = taskGroups(tasks, requests);
  const active = [...groups.running, ...groups.merging];
  const first = preferred(pending);
  const meeting = messages.at(-1)?.meetingLive;
  const media = messages.at(-1)?.mediaMode;
  const creating = media && media !== 'chat';
  const lead = state.activeAgent ?? (activity === 'reviewing' ? config.reviewer : config.lead);
  const speakers = meeting?.speaking.length ? meeting.speaking : [lead];
  const label = pending.length
    ? requestSummary(pending) + (active.length ? ' · ' + active.length + ' 项执行中' : '')
    : activity === 'thinking'
      ? creating
        ? '生成作品'
        : phase || '分析需求与项目'
      : meeting
        ? meeting.synthesizing
          ? '汇总讨论'
          : '评审分工'
        : phase || '准备执行';
  const total = tasks.length;
  const elapsed = (start?: number) => (start && now - start >= 1000 ? formatDuration(now - start) : '0s');
  return (
    <section aria-label="实时进度" className="shrink-0 px-3 py-1.5 mx-4 mb-1 rounded-lg bg-activity-soft text-xs">
      <div className="flex gap-3 items-center whitespace-nowrap overflow-hidden">
        <button
          className="inline-flex shrink-0 gap-1.5 items-center font-medium cursor-pointer text-activity disabled:cursor-default"
          disabled={!active.length}
          aria-expanded={expanded && !!active.length}
          onClick={() => setExpanded(!expanded)}
        >
          {active.length ? (
            <ChevronDown size={14} className={expanded ? '' : '-rotate-90'} />
          ) : (
            <span className="size-1.5 rounded-full bg-activity animate-pulse-dot" />
          )}
          实时进度
        </button>
        {first ? (
          <button
            className="truncate max-w-[45%] cursor-pointer hover:underline text-ink-secondary"
            title={label}
            onClick={() => onRequest(first.id)}
          >
            {label}
          </button>
        ) : (
          <span className="truncate text-ink-secondary max-w-[45%]" title={label} role="status">
            {label}
          </span>
        )}
        {mascotMode !== 'off' &&
          pending.slice(0, 3).map(
            (c) =>
              c.participants[0] && (
                <button
                  key={c.id}
                  className="cursor-pointer shrink-0"
                  title={c.query.question}
                  aria-label={'查看 ' + agentMeta(c.participants[0].agent).shortName + ' 的请求'}
                  onClick={() => onRequest(c.id)}
                >
                  <AgentSprite
                    agent={c.participants[0].agent}
                    size={24}
                    state={requestStatus(c).tone === 'err' ? 'error' : 'thinking'}
                  />
                </button>
              ),
          )}
        {!active.length &&
          !pending.length &&
          (activity !== 'running' || phase.includes('Lead')) &&
          !creating &&
          speakers.map((id) => (
            <span key={id} className="flex items-center gap-1.5">
              {mascotMode !== 'off' ? (
                <AgentSprite agent={id} state={activity === 'reviewing' ? 'done' : 'thinking'} size={24} />
              ) : (
                <Signal agent={id} />
              )}
              {agentMeta(id).shortName}
            </span>
          ))}
        {!!active.length && mascotMode !== 'off' && (
          <span className="flex items-end gap-1 shrink-0" aria-hidden="true">
            {active.slice(0, 4).map((t) => (
              <AgentSprite
                key={t.task.id}
                agent={t.agent}
                state={t.status === 'merging' ? 'merging' : 'working'}
                size={24}
              />
            ))}
            {active.length > 4 && <span className="text-[10px] text-ink-muted font-mono">+{active.length - 4}</span>}
          </span>
        )}
        <div className="flex-1 min-w-0 flex gap-1 overflow-hidden">
          {tasks.map((t) => {
            const help = requests.get(t.task.id);
            const state = help && requestStatus(help);
            return (
              <span
                key={t.task.id}
                className="h-1.5 rounded-full flex-1 bg-active"
                title={[t.task.id, t.task.title, state?.label ?? dependency(t, tasks)].filter(Boolean).join(' · ')}
                style={{
                  backgroundColor: help
                    ? statusColor(help)
                    : t.status === 'done'
                      ? 'var(--status-ok)'
                      : t.status === 'queued'
                        ? undefined
                        : t.status === 'running' || t.status === 'merging'
                          ? 'var(--agent-' + agentMeta(t.agent).color + ')'
                          : 'var(--status-warn)',
                  opacity: !help && t.status === 'running' ? 0.6 : 1,
                }}
              />
            );
          })}
        </div>
        {!!total && (
          <span className="font-medium tabular-nums">
            {done}/{total} 完成
          </span>
        )}
        <span className="tabular-nums text-ink-muted">{elapsed(jobStartedAt)}</span>
        {execution && openBoard && (
          <button className="flex items-center text-activity cursor-pointer" onClick={openBoard}>
            看板
            <ArrowUpRight size={13} />
          </button>
        )}
      </div>
      {expanded && !!active.length && (
        <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-2 max-h-[22vh] overflow-auto">
          {active.map((t) => {
            const last = t.steps?.at(-1);
            const quiet = Math.max(0, Math.floor((now - (t.lastOutputAt ?? t.startedAt ?? now)) / 1000));
            const merging = t.status === 'merging';
            const retrying = t.retries?.at(-1)?.started === false;
            const lastHandoff = t.handoffHistory?.at(-1);
            return (
              <button
                key={t.task.id}
                onClick={() => setSelected(t.task.id)}
                className="text-left overflow-hidden border border-line hover:border-line-strong rounded-xl py-2 px-3 cursor-pointer flex items-center gap-2.5"
                style={{ backgroundColor: 'var(--agent-' + agentMeta(t.agent).color + '-soft)' }}
              >
                {mascotMode !== 'off' ? (
                  lastHandoff && !merging ? (
                    <PixelHandoffCue fromAgent={lastHandoff.fromAgent} toAgent={lastHandoff.toAgent} size={30} />
                  ) : (
                    <AgentSprite agent={t.agent} state={merging ? 'merging' : 'working'} size={42} shadow />
                  )
                ) : null}
                <div className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {mascotMode === 'off' ? merging ? <GitMerge size={14} /> : <Signal agent={t.agent} /> : null}
                    {agentMeta(t.agent).shortName}{' '}
                    <span className="font-mono text-ink-secondary truncate">{t.task.id}</span>
                    <span className="ml-auto font-normal tabular-nums text-ink-secondary">
                      {merging ? '待合并' : elapsed(t.startedAt)}
                    </span>
                  </span>
                  <span className="block truncate mt-0.5">{t.task.title}</span>
                  <span className="flex gap-2 mt-0.5 text-[11px] text-ink-secondary">
                    <span className="truncate flex-1">
                      {merging
                        ? t.filesChanged.length + ' 个文件'
                        : last?.files?.at(-1) || last?.label || '等待工具输出'}
                    </span>
                    {retrying && !merging ? '等待重试' : !merging && (
                      <span className={quiet >= 90 ? 'text-warn' : ''}>
                        {quiet < 5
                          ? '刚有活动'
                          : quiet >= 60
                            ? Math.floor(quiet / 60) + ' 分钟无输出'
                            : quiet + ' 秒前'}
                      </span>
                    )}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
      {selected && (
        <LogDrawer waiting={requests.has(selected) ? requestStatus(requests.get(selected)!).label : undefined}
          record={tasks.find((t) => t.task.id === selected) ?? null} onClose={() => setSelected('')} />
      )}
    </section>
  );
}
