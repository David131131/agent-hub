import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { observeScene } from './sceneClock';
import { providerId, type AgentId } from '../../shared/types.js';
import { AgentDot } from '../ui/Icons';
import { getMascotProfile, poseForState, type MascotVisualState } from './registry.js';

interface AgentSpriteProps {
  agent: AgentId;
  state?: MascotVisualState;
  size?: number;
  shadow?: boolean;
  bubble?: string;
  flipX?: boolean;
  /** Use the dedicated 2-frame hands-on-keyboard seated pose when working/thinking at a desk. */
  seatedTyping?: boolean;
  /** Slow typing cadence (e.g. quiet long-running command with no output yet). */
  slowTyping?: boolean;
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
  seatedTyping = false,
  slowTyping = false,
  className = '',
  title,
}: AgentSpriteProps) {
  const [frame, setFrame] = useState<0 | 1>(0);
  const profile = getMascotProfile(agent);
  const useTyping = !!profile && seatedTyping && (state === 'working' || state === 'thinking');

  const image=useRef<HTMLImageElement>(null);
  const [visible,show]=useState(true);
  const idlePose=useTyping?slowTyping:state==='idle';
  useEffect(()=>{
    if(image.current)return observeScene(image.current,idlePose,useTyping?show:undefined);
  },[idlePose,useTyping,profile]);

  useEffect(() => {
    if (!useTyping || !visible) {
      setFrame(0);
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setFrame(0);
      return;
    }
    // Natural asymmetric blink rhythm for sprites whose frame 2 closes eyes.
    const pid = agent.split('@', 1)[0];
    const blinksOnFrame2 = pid === 'claude' || pid === 'codex' || pid === 'kimi' || pid === 'lmstudio';
    let timer: number | undefined;
    let cancelled = false;
    let current: 0 | 1 = 0;

    const tick = () => {
      if (cancelled) return;
      const waitMs = slowTyping
        ? current === 0
          ? 1600
          : 520
        : blinksOnFrame2
          ? current === 0
            ? 980
            : 340
          : 380;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        current = current === 0 ? 1 : 0;
        setFrame(current);
        tick();
      }, waitMs);
    };

    setFrame(0);
    tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [useTyping, slowTyping, agent, visible]);

  // No licensed official Doubao artwork is bundled. Keep its identity text-only.
  if (!profile && providerId(agent) !== 'doubao') {
    return <AgentDot agent={agent} size={size >= 40 ? 'md' : 'sm'} pulse={state === 'working' || state === 'thinking'} />;
  }
  const pose = useTyping ? (frame === 0 ? 'typing1' : 'typing2') : poseForState(state);
  // Seated typing already animates via alternating frames — keep body bob super subtle instead of tilting hands off keyboard.
  const anim = useTyping ? (slowTyping ? 'mascot-anim-idle' : '') : ANIMATION_CLASS[state];

  return (
    <span
      className={`relative inline-flex shrink-0 items-end justify-center select-none ${className}`}
      style={{ width: size, height: size }}
      title={title ?? (profile ? `${profile.persona} · ${profile.roleLine}` : tr("豆包"))}
      aria-label={`${profile?.persona ?? tr("豆包")}${state === 'error' ? tr(" · 异常") : ''}`}
    >
      {bubble ? (
        <span
          className="absolute -top-2.5 left-1/2 -translate-x-1/2 z-10 px-1.5 py-0.5 rounded-full bg-surface border border-line text-[9.5px] font-mono leading-none text-ink-secondary shadow-xs whitespace-nowrap"
          aria-hidden="true"
        >
          {bubble}
        </span>
      ) : state === 'error' ? (
        <span
          aria-hidden="true"
          className="absolute top-0 right-0 z-10 inline-flex items-center justify-center rounded-full bg-err text-canvas font-bold leading-none"
          style={{ width: '25%', height: '25%', minWidth: 11, minHeight: 11, fontSize: Math.max(9, Math.round(size * 0.18)) }}
        >
          !
        </span>
      ) : null}
      {profile && shadow ? (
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
      {profile ? (
        <img
          ref={image}
          src={profile.sprites[pose]}
          alt={profile.persona}
          width={size}
          height={size}
          draggable={false}
          className={`pixelated-sprite relative z-[1] w-full h-full object-contain object-bottom ${anim}`}
          style={flipX ? { transform: 'scaleX(-1)' } : undefined}
        />
      ) : (
        <span
          role="img"
          aria-label={tr("豆包")}
          className="inline-flex self-center items-center justify-center rounded-full border border-line bg-surface font-semibold text-ink leading-none"
          style={{ width: '80%', height: '80%', fontSize: Math.round(size * 0.44) }}
        >
          {tr("豆")}
        </span>
      )}
    </span>
  );
}
