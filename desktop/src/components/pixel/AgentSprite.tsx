import type { AgentId } from '../../shared/types';
import { AgentDot } from '../ui/Icons';
import { getMascotProfile, poseForState, type MascotVisualState } from './registry';

interface AgentSpriteProps {
  agent: AgentId;
  state?: MascotVisualState;
  size?: number;
  shadow?: boolean;
  bubble?: string;
  flipX?: boolean;
  className?: string;
  title?: string;
}

const ANIMATION_CLASS: Record<MascotVisualState, string> = {
  idle: 'mascot-anim-idle',
  thinking: 'mascot-anim-think',
  working: 'mascot-anim-work',
  merging: 'mascot-anim-merge',
  done: 'mascot-anim-happy',
  error: 'mascot-anim-error',
};

export function AgentSprite({
  agent,
  state = 'idle',
  size = 44,
  shadow = false,
  bubble,
  flipX = false,
  className = '',
  title,
}: AgentSpriteProps) {
  const profile = getMascotProfile(agent);
  if (!profile) {
    return <AgentDot agent={agent} size={size >= 40 ? 'md' : 'sm'} pulse={state === 'working' || state === 'thinking'} />;
  }
  const pose = poseForState(state);
  const src = profile.sprites[pose];
  const anim = ANIMATION_CLASS[state];

  return (
    <span
      className={`relative inline-flex shrink-0 items-end justify-center select-none ${className}`}
      style={{ width: size, height: size }}
      title={title ?? `${profile.persona} · ${profile.roleLine}`}
      aria-label={profile.persona}
    >
      {bubble ? (
        <span
          className="absolute -top-2.5 left-1/2 -translate-x-1/2 z-10 px-1.5 py-0.5 rounded-full bg-surface border border-line text-[9.5px] font-mono leading-none text-ink-secondary shadow-xs whitespace-nowrap"
          aria-hidden="true"
        >
          {bubble}
        </span>
      ) : null}
      {shadow ? (
        <span
          className="absolute bottom-[2px] left-1/2 -translate-x-1/2 rounded-full pointer-events-none"
          style={{
            width: Math.round(size * 0.56),
            height: Math.max(4, Math.round(size * 0.11)),
            backgroundColor: 'var(--mascot-shadow)',
          }}
          aria-hidden="true"
        />
      ) : null}
      <img
        src={src}
        alt={profile.persona}
        width={size}
        height={size}
        draggable={false}
        className={`pixelated-sprite relative z-[1] w-full h-full object-contain object-bottom ${anim}`}
        style={flipX ? { transform: 'scaleX(-1)' } : undefined}
      />
    </span>
  );
}
