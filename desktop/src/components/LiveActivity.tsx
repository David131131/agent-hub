import { phaseLabelFor } from '../i18n/phase';
import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { AgentId, HubConfig, WorkspaceState } from '../shared/types';
import { agentMeta, formatDuration } from '../shared/routing';
import {
  byTask,
  preferred,
  requestStatus,
  requestSummary,
  statusColor,
  taskGroups,
} from './assistance/displayState';
import { LogDrawer } from './LogDrawer';
import { AgentSprite } from './pixel/AgentSprite';
import { StudioTaskCard, type RenderTaskControls } from './StudioTaskCard';
import { controlWait, diagnostic, isWaiting, quietAfterMs, silentFor, waitingFor } from './taskProgress';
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
  renderTaskControls,
}: {
  renderTaskControls?: RenderTaskControls;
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
  const pending = (state.requests ?? []).filter(card => !execution || !state.runId || !card.runId || card.runId === state.runId);
  const requests = byTask(pending, state.runId, tasks);
  const groups = taskGroups(tasks, requests);
  const active = [...groups.running, ...groups.merging].filter(t => !isWaiting(t));
  const waiting = tasks.filter(t => !requests.has(t.task.id) && isWaiting(t));
  const quiet = active.filter(t => (silentFor(t, now) ?? 0) >= quietAfterMs);
  const issues = tasks.filter(t => diagnostic(t));
  const ordered = [...groups.help, ...groups.running, ...groups.merging, ...groups.queued, ...groups.finished];
  const unmapped = pending.filter(card => !tasks.some(t => requests.get(t.task.id)?.id === card.id));
  const selectedRecord = tasks.find(t => t.task.id === selected);
  const waitReason = (task: (typeof tasks)[number]) => waitingFor(task, tasks, requests, state.runMode, execution);
  const first = preferred(pending);
  const meeting = messages.at(-1)?.meetingLive;
  const media = messages.at(-1)?.mediaMode;
  const creating = media && media !== 'chat';
  const lead = state.activeAgent ?? (activity === 'reviewing' ? config.reviewer : config.lead);
  const speakers = meeting?.speaking.length ? meeting.speaking : [lead];
  const label = pending.length
    ? requestSummary(pending) + (active.length ? ' · ' + active.length + tr(" 项执行中") : '')
    : activity === 'thinking'
      ? creating
        ? tr("生成作品")
        : phaseLabelFor(phase) || tr("分析需求与项目")
      : meeting
        ? meeting.synthesizing
          ? tr("汇总讨论")
          : tr("评审分工")
        : waiting.length
          ? [controlWait(waiting[0]) || tr("等待重试"), active.length ? active.length + tr(" 项执行中") : phaseLabelFor(phase)].filter(Boolean).join(' · ')
          : phaseLabelFor(phase) || tr("准备执行");
  const total = tasks.length;
  const elapsed = (start?: number) => start === undefined ? undefined : formatDuration(Math.max(0, now - start));
  return (
    <section aria-label={tr("实时进度")} className="shrink-0 min-w-0 px-3 py-1.5 mx-4 mb-1 rounded-lg bg-activity-soft text-xs">
      <div className="flex gap-2 items-center whitespace-nowrap overflow-hidden">
        <button
          className="inline-flex shrink-0 gap-1.5 items-center font-medium cursor-pointer text-activity disabled:cursor-default"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={14} className={expanded ? '' : '-rotate-90'} />
          {tr("实时进度")}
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
        {!!issues.length && <span className="text-err text-[11px]">{issues.length}{tr(" 异常")}</span>}
        {!!quiet.length && <span className="text-warn text-[11px]">{quiet.length}{tr(" 静默")}</span>}
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {mascotMode !== 'off' &&
            pending.slice(0, 3).map(
              (c) =>
                c.participants[0] && (
                  <button
                    key={c.id}
                    className="cursor-pointer shrink-0"
                    title={c.query.question}
                    aria-label={tr("查看 ") + agentMeta(c.participants[0].agent).shortName + tr(" 的请求")}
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
            speakers.slice(0, 3).map((id) => (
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
                  state={t.status === 'merging' ? 'merging' : quiet.includes(t) ? 'thinking' : 'working'}
                  size={24}
                />
              ))}
              {active.length > 4 && <span className="text-[10px] text-ink-muted font-mono">+{active.length - 4}</span>}
            </span>
          )}
        </div>
        <div className="flex-1 min-w-0 flex gap-1 overflow-hidden">
          {tasks.map((t) => {
            const help = requests.get(t.task.id);
            const state = help && requestStatus(help);
            return (
              <span
                key={t.task.id}
                className="h-1.5 rounded-full flex-1 bg-active"
                title={[t.task.id, t.task.title, state?.label ?? waitReason(t) ?? t.steps?.at(-1)?.label].filter(Boolean).join(' · ')}
                style={{
                  backgroundColor: help
                    ? statusColor(help)
                    : isWaiting(t) ? 'var(--status-warn)'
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
          <span className="font-medium tabular-nums shrink-0">
            {done}/{total}{tr(" 完成")}
          </span>
        )}
        <span className="tabular-nums text-ink-muted">{elapsed(jobStartedAt)}</span>
        {execution && openBoard && (
          <button className="flex shrink-0 items-center text-activity cursor-pointer" onClick={openBoard}>
            {tr("看板")}
            <ArrowUpRight size={13} />
          </button>
        )}
      </div>
      {expanded && (
        <div aria-label={tr("成员工作区")} role="region"
          className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,270px),1fr))] items-start gap-2 max-h-[min(40vh,380px)] overflow-y-auto overscroll-contain pb-0.5">
          {unmapped.map(card => (
            <button key={card.id} type="button" onClick={() => onRequest(card.id)}
              className="surface-card rounded-xl p-3 flex items-center text-left gap-2 cursor-pointer hover:bg-hover">
              {mascotMode !== 'off' && card.participants[0] && <AgentSprite agent={card.participants[0].agent} state="thinking" size={36} />}
              <span className="min-w-0">
                <span className="block font-medium">{card.participants.map(p => agentMeta(p.agent).shortName).join('、')} · {requestStatus(card).label}</span>
                <span className="block mt-1 text-ink-secondary [overflow-wrap:anywhere] line-clamp-2">{card.query.question}</span>
              </span>
            </button>
          ))}
          {!tasks.length && !pending.length && speakers.map(agent => (
            <div key={agent} className="surface-card flex items-center gap-2 p-3 rounded-xl">
              {mascotMode !== 'off' ? <AgentSprite agent={agent} state="thinking" size={36} /> : <Signal agent={agent} />}
              <span className="min-w-0"><b>{agentMeta(agent).shortName}</b><span className="block mt-1 text-ink-secondary truncate">{label}</span></span>
            </div>
          ))}
          {ordered.map(task => {
            const id = task.task.id;
            const help = requests.get(id);
            return (
              <StudioTaskCard compact key={id} record={task} now={now} waiting={waitReason(task)} help={help}
                onOpen={() => help ? onRequest(help.id) : setSelected(id)}
                onLog={() => setSelected(id)}
                renderTaskControls={renderTaskControls} />
            );
          })}
        </div>
      )}
      {selectedRecord && (
        <LogDrawer waiting={waitReason(selectedRecord)} record={selectedRecord} runId={state.runId ?? undefined}
          delivery={state.delivery} onClose={() => setSelected('')} />
      )}
    </section>
  );
}
