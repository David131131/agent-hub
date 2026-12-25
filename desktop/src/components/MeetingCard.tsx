import { tr } from '../i18n/index.js';
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Loader2, Users } from 'lucide-react';
import { agentMeta, formatDuration } from '../shared/routing';
import type { AgentId, MeetingEntry, MeetingResult } from '../shared/types';
import { AgentDot } from './ui/Icons';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelMeetingStage } from './pixel/PixelStage';
import { shouldShowMascot, useMascotMode } from './pixel/registry';


function renderInline(line: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={idx} className="font-mono text-[11px] px-1 py-0.5 rounded bg-hover text-ink">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function MeetingNotes({ text }: { text: string }) {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  return (
    <div className="space-y-1 text-[12.5px] leading-relaxed text-ink-secondary">
      {lines.map((line, i) => {
        const t = line.trim();
        if (/^[-•*]\s+/.test(t)) {
          return (
            <div key={i} className="flex gap-1.5 pl-0.5">
              <span className="text-ink-muted select-none">•</span>
              <p className="m-0 flex-1">{renderInline(t.replace(/^[-•*]\s+/, ''))}</p>
            </div>
          );
        }
        return (
          <p key={i} className="m-0">
            {renderInline(t)}
          </p>
        );
      })}
    </div>
  );
}

interface MeetingCardProps {
  meeting?: MeetingResult;
  live?: {
    goal: string;
    participants: AgentId[];
    speaking: AgentId[];
    synthesizing: boolean;
    entries: MeetingEntry[];
  };
}

export function MeetingCard({ meeting, live }: MeetingCardProps) {
  const mascotMode = useMascotMode();
  const isLive = !!live && !meeting;
  const [open, setOpen] = useState(isLive);
  useEffect(() => setOpen(isLive), [isLive]);
  const entries = meeting ? meeting.entries : live?.entries ?? [];
  const speaking = isLive ? live?.speaking ?? [] : [];
  const synthesizing = isLive ? !!live?.synthesizing : false;
  const participants = meeting
    ? meeting.entries.filter((e) => e.status !== 'skipped').map((e) => e.agent)
    : live?.participants ?? [];
  const hasFailures = entries.some((e) => e.status === 'failed');
  const showMascots = shouldShowMascot(mascotMode, isLive);

  const statusText = synthesizing
    ? tr("汇总拍板中…")
    : isLive
      ? tr("团队评审中…")
      : hasFailures
        ? tr("{0} 位反馈 · 有发言失败", entries.filter((e) => e.status === 'ok').length)
        : tr("{0} 位成员已反馈", entries.filter((e) => e.status === 'ok').length);

  return (
    <div className="surface-card rounded-2xl overflow-hidden animate-fade-up">
      <button
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-hover/40 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6.5 h-6.5 rounded-lg bg-hover flex items-center justify-center text-ink-secondary shrink-0">
            <Users className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-ink">{tr("项目启动评审会")}</span>
              <span className="inline-flex items-center gap-1">
                {participants.map((id) =>
                  showMascots ? (
                    <AgentSprite
                      key={id}
                      agent={id}
                      state={speaking.includes(id) ? 'working' : 'idle'}
                      size={22}
                    />
                  ) : (
                    <AgentDot key={id} agent={id} size="xs" pulse={speaking.includes(id)} />
                  ),
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium"
            style={
              isLive
                ? { color: 'var(--status-active)', backgroundColor: 'var(--status-active-soft)' }
                : hasFailures
                  ? { color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }
                  : { color: 'var(--status-ok)', backgroundColor: 'var(--status-ok-soft)' }
            }
          >
            {isLive ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
            {statusText}
          </span>
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-ink-muted" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-ink-muted" />
          )}
        </div>
      </button>

      {open ? (
        <div>
          {isLive && mascotMode !== 'off' ? (
            <PixelMeetingStage
              participants={participants}
              speaking={speaking}
              entries={entries}
              synthesizing={synthesizing}
            />
          ) : null}
          <div className="border-t border-line divide-y divide-line/70">
          {entries.map((entry) => (
            <div key={entry.agent} className="px-4 py-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {showMascots ? (
                    <AgentSprite
                      agent={entry.agent}
                      state={entry.status === 'failed' ? 'error' : entry.status === 'ok' ? 'done' : 'idle'}
                      size={24}
                    />
                  ) : (
                    <AgentDot agent={entry.agent} size="sm" />
                  )}
                  <span className="text-[12px] font-semibold text-ink">
                    {agentMeta(entry.agent).shortName}
                  </span>
                  <span className="text-[11px] text-ink-muted truncate">{entry.role}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {entry.status === 'skipped' ? (
                    <span className="text-[10.5px] text-ink-muted bg-hover px-1.5 py-0.5 rounded">
                      {tr("未参会")}
                    </span>
                  ) : entry.status === 'failed' ? (
                    <span className="text-[10.5px] text-err bg-err-soft px-1.5 py-0.5 rounded">
                      {tr("发言失败")}
                    </span>
                  ) : entry.durationMs > 0 ? (
                    <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                      {formatDuration(entry.durationMs)}
                    </span>
                  ) : null}
                </div>
              </div>
              {entry.message ? (
                <div className="pl-4">
                  <MeetingNotes text={entry.message} />
                </div>
              ) : entry.error ? (
                <p className="m-0 pl-4 text-[11.5px] text-ink-muted">{entry.error}</p>
              ) : null}
            </div>
          ))}

          {speaking
            .filter((id) => !entries.some((e) => e.agent === id))
            .map((id) => (
              <div key={`speaking-${id}`} className="px-4 py-3 flex items-center gap-2 text-[12px] text-ink-muted">
                <AgentDot agent={id} size="sm" pulse />
                <span className="font-medium text-ink-secondary">{agentMeta(id).shortName}</span>
                <span>{agentMeta(id).role}</span>
                <span className="ml-auto inline-flex items-center gap-1 text-[11px]">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {tr("审阅项目并思考中…")}
                </span>
              </div>
            ))}

          {synthesizing ? (
            <div className="px-4 py-3 bg-canvas/70 flex items-center gap-2 text-[12px] text-ink-secondary">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-claude" />
              <span>{tr("Lead 正在汇总各位意见，调整分工与依赖并生成最终计划…")}</span>
            </div>
          ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
