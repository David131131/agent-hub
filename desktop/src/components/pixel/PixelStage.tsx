import { tr } from '../../i18n/index.js';
import { ArrowRight } from 'lucide-react';
import { agentMeta } from '../../shared/routing';
import type { AgentId, MeetingEntry } from '../../shared/types';
import { AgentSprite } from './AgentSprite';
import { getMascotProfile } from './registry';

export function PixelWelcomeRow({ agents }: { agents: AgentId[] }) {
  const shown = agents.slice(0, 6);
  return (
    <div className="flex flex-wrap items-end justify-center gap-5 mb-3 px-4 py-1" aria-label={tr("已启用团队角色")}>
      {shown.map((id) => {
        const profile = getMascotProfile(id);
        return (
          <div key={id} className="flex flex-col items-center gap-1 group">
            <AgentSprite
              agent={id}
              state="idle"
              size={64}
              shadow
              className="transition-transform duration-150 group-hover:-translate-y-0.5"
              title={`${agentMeta(id).shortName}${profile ? ` · ${profile.persona}（${profile.roleLine}）` : ''}`}
            />
            <span className="text-[11px] font-medium text-ink-muted tracking-[-0.01em]">
              {profile?.persona ?? agentMeta(id).shortName}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function PixelMeetingStage({
  participants,
  speaking,
  entries,
  synthesizing,
}: {
  participants: AgentId[];
  speaking: AgentId[];
  entries: MeetingEntry[];
  synthesizing: boolean;
}) {
  return (
    <div className="px-4 pt-4 pb-2.5 bg-canvas/70 border-t border-line flex flex-col items-center gap-2">
      <div className="relative flex flex-wrap items-end justify-center gap-5 sm:gap-7">
        {participants.map((id) => {
          const entry = entries.find((e) => e.agent === id);
          const isSpeaking = speaking.includes(id);
          const state = isSpeaking
            ? 'working'
            : entry?.status === 'failed'
              ? 'error'
              : entry?.status === 'ok'
                ? 'done'
                : synthesizing
                  ? 'thinking'
                  : 'idle';
          const bubble = isSpeaking ? '…' : entry?.status === 'ok' ? '✓' : entry?.status === 'failed' ? '!' : undefined;
          return (
            <div key={id} className="flex flex-col items-center gap-1">
              <AgentSprite agent={id} state={state} size={52} shadow bubble={bubble} />
              <span className="text-[10.5px] font-medium text-ink-secondary leading-none">
                {agentMeta(id).shortName}
              </span>
            </div>
          );
        })}
      </div>
      <div className="w-48 max-w-[75%] h-1.5 rounded-full bg-active/70" aria-hidden="true" />
      <span className="text-[11px] text-ink-muted">
        {synthesizing ? tr("正在汇总各方意见并拟定最终分工…") : tr("正在各自审阅项目并提出分工建议…")}
      </span>
    </div>
  );
}

export function PixelHandoffCue({
  fromAgent,
  toAgent,
  size = 34,
}: {
  fromAgent: AgentId;
  toAgent: AgentId;
  size?: number;
}) {
  return (
    <div
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xl bg-warn-soft/75 text-warn shrink-0"
      title={tr("{0} 额度不足，已把进度交给 {1} 接力", agentMeta(fromAgent).shortName, agentMeta(toAgent).shortName)}
    >
      <AgentSprite agent={fromAgent} state="error" size={size} />
      <span className="relative flex items-center w-6 justify-center" aria-hidden="true">
        <ArrowRight className="w-3.5 h-3.5 opacity-60" />
        <span className="handoff-scroll-dot absolute w-2 h-1.5 rounded-[1px] bg-warn" />
      </span>
      <AgentSprite agent={toAgent} state="working" size={size} />
    </div>
  );
}
