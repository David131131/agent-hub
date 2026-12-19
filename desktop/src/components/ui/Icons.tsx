import type { AgentId } from '../../shared/types';

export function HubLogo({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" className="stroke-current" strokeWidth="1.75" />
      <circle cx="12" cy="7.75" r="1.8" fill="var(--agent-claude)" />
      <circle cx="7.75" cy="15.25" r="1.8" fill="var(--agent-codex)" />
      <circle cx="16.25" cy="15.25" r="1.8" fill="var(--agent-gemini)" />
      <path
        d="M11.1 9.3L8.6 13.7M12.9 9.3L15.4 13.7M9.6 15.25H14.4"
        className="stroke-current"
        strokeOpacity="0.45"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AgentDot({ agent, pulse = false, size = 'sm' }: { agent: AgentId; pulse?: boolean; size?: 'xs' | 'sm' | 'md' }) {
  const colorMap: Record<AgentId, string> = {
    claude: 'var(--agent-claude)',
    codex: 'var(--agent-codex)',
    gemini: 'var(--agent-gemini)',
  };
  const dim = size === 'xs' ? 'w-1.5 h-1.5' : size === 'md' ? 'w-2.5 h-2.5' : 'w-2 h-2';
  return (
    <span
      className={`inline-block shrink-0 rounded-full ${dim} ${pulse ? 'animate-pulse-dot' : ''}`}
      style={{ backgroundColor: colorMap[agent] }}
    />
  );
}
