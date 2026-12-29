import { useVisibleScene } from './sceneClock';
import { language, tr } from '../../i18n/index.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import type { AgentId, LiveTaskRecord } from '../../shared/types';
import { isWaiting, quietAfterMs } from '../taskProgress';
import { requestSummary, type Card } from '../assistance/displayState';
import { pickDialogue } from './dialogue';
import { AgentSprite } from './AgentSprite';
import { StudioActivities } from './StudioActivities';
import { PixelDesk } from './PixelDesk';
import { PixelHandoffCue } from './PixelStage';
import { findNewlyCompletedAgents, findNewlyStartedAgents, studioSlotsForTasks, type DeskSlot, type MemberDesk } from './studioState';

const COLLAPSED_KEY = 'agent-hub-studio-collapsed';
const MAX_BUBBLES = 2;

interface BubbleEntry {
  text: string;
  locale: ReturnType<typeof language>;
  at: number;
  expiresAt: number;
  priority: number;
  status?: DeskSlot['status'];
}

interface PokeEntry {
  kind: 'hop' | 'spam';
  nonce: number;
  until: number;
}

type StudioProps = {
  tasks: LiveTaskRecord[];
  requests?: Map<string,Card>;
  waitReason?: (task: LiveTaskRecord) => string | undefined;
  onSelectTask: (taskId: string) => void;
  team?: never;
  compact?: never;
} | {
  team: MemberDesk[];
  compact?: boolean;
  tasks?: never;
  requests?: never;
  waitReason?: never;
  onSelectTask?: never;
};

const emptyTasks: LiveTaskRecord[] = [];

export function PixelBoardStudio({tasks = emptyTasks, requests, waitReason, onSelectTask, team, compact}: StudioProps) {
  const key = team ? 'agent-hub-team-studio-collapsed' : COLLAPSED_KEY;
  const [preference, setPreference] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? null : saved === '1';
    } catch { return null; }
  });
  const collapsed = preference ?? !!compact;
  function toggle() {
    setPreference(!collapsed);
    try { localStorage.setItem(key, collapsed ? '0' : '1'); } catch { /* In-memory preference. */ }
  }
  const [now, setNow] = useState(Date.now);
  const [bubbles, setBubbles] = useState<Record<string, BubbleEntry>>({});
  const [celebrating, setCelebrating] = useState<Record<string, number>>({});
  const [pokes, setPokes] = useState<Record<string, PokeEntry>>({});
  const prevStatusesRef = useRef<Map<AgentId, DeskSlot['status']> | null>(null);
  const lastBubbleTextRef = useRef<Map<AgentId, string>>(new Map());
  const pokeTimesRef = useRef<Map<AgentId, number[]>>(new Map());
  const lastPokeAtRef = useRef<Map<AgentId, number>>(new Map());
  const mutterCursorRef = useRef(0);
  const frame=useRef<HTMLElement>(null);
  const visible=useVisibleScene(frame);
  const slotsRef = useRef<DeskSlot[]>([]);
  const bubblesRef = useRef<Record<string, BubbleEntry>>({});

  const slots = useMemo<DeskSlot[]>(() => team ?? studioSlotsForTasks(tasks, now, waitReason, requests),
    [team, tasks, now, waitReason, requests]);
  slotsRef.current = slots;
  bubblesRef.current = bubbles;

  const anyRunning = !team && !collapsed && slots.some((s) => s.status === 'running' || s.status === 'merging');
  const activeWorkersCount = slots.filter(s => s.activeCount>0).length;
  const controlled = tasks.filter(task => !requests?.has(task.task.id) && isWaiting(task)).length;
  const attention = [requestSummary([...new Set(requests?.values())]), controlled ? controlled + tr(" 项暂停或等待") : ''].filter(Boolean).join(' · ');
  const doneWorkersCount = slots.filter((s) => s.status === 'done').length;

  // A team desk has no elapsed clock. Only tick while an animation needs cleanup.
  const hasTransient =
    Object.keys(bubbles).length > 0 || Object.keys(celebrating).length > 0 || Object.keys(pokes).length > 0;
  useEffect(() => {
    if (!visible || (!anyRunning && !hasTransient)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [anyRunning, hasTransient, visible]);

  const pushBubble = (agent: AgentId, text: string, durationMs: number, ts = Date.now(), priority = 1) => {
    const status = slotsRef.current.find(s => s.agent === agent)?.status;
    const locale = language();
    lastBubbleTextRef.current.set(agent, text);
    setBubbles((prev) => {
      const next: Record<string, BubbleEntry> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.expiresAt > ts && k !== agent) next[k] = v;
      }
      next[agent] = { text, locale, status, at: ts, expiresAt: ts + durationMs, priority };
      const entries = Object.entries(next)
        .sort((a, b) => b[1].priority - a[1].priority || b[1].at - a[1].at)
        .slice(0, MAX_BUBBLES);
      return Object.fromEntries(entries);
    });
  };

  // Detect live status transitions (`queued -> running`, `running -> done`) without spamming history loads.
  useEffect(() => {
    const ts = Date.now();
    const prev = prevStatusesRef.current;
    prevStatusesRef.current = new Map(slots.map((s) => [s.agent, s.status]));
    if (collapsed || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const newlyCompleted = findNewlyCompletedAgents(prev, slots);
    const newlyStarted = findNewlyStartedAgents(prev, slots);

    // Emit "started" first, then "completed" LAST so celebration lines always win bubble priority.
    for (const id of newlyStarted) {
      if (newlyCompleted.length >= MAX_BUBBLES) break;
      const line = pickDialogue(id, 'working', lastBubbleTextRef.current.get(id));
      pushBubble(id, line, 2400, ts, 1);
    }

    if (newlyCompleted.length > 0) {
      setCelebrating((old) => {
        const next = { ...old };
        for (const id of newlyCompleted) next[id] = ts + 4500;
        return next;
      });
      for (const id of newlyCompleted) {
        const line = pickDialogue(id, 'done', lastBubbleTextRef.current.get(id));
        pushBubble(id, line, 4500, ts + 1, 2);
      }
    }
  }, [slots, collapsed]);

  // Slow, cozy ambient muttering loop ("碎碎念"), priority 0 so pokes/done/start always win.
  useEffect(() => {
    if (!visible || collapsed || !slots.length || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let cancelled = false;
    let timer: number | undefined;
    let first = true;

    const schedule = () => {
      if (cancelled) return;
      const live = slotsRef.current.some((s) => s.status === 'running' || s.status === 'merging');
      const delayMs = first
        ? live
          ? 5200
          : 7500
        : live
          ? 8500 + Math.floor(Math.random() * 5000)
          : 13000 + Math.floor(Math.random() * 6000);
      first = false;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        const currentSlots = slotsRef.current.filter(s => !s.request && !s.waitLabel);
        const ts = Date.now();
        const activeBubbles = Object.values(bubblesRef.current).filter((b) => b.expiresAt > ts);
        // Only emit an ambient whisper when at most 1 bubble is currently on screen and none is priority >= 2.
        const busyWithUrgent = activeBubbles.some((b) => b.priority >= 2);
        if (currentSlots.length > 0 && activeBubbles.length < 1 && !busyWithUrgent) {
          const runningSlots = currentSlots.filter((s) => s.status === 'running' || s.status === 'merging');
          const pool = runningSlots.length && Math.random() < 0.72 ? runningSlots : currentSlots;
          const slot = pool[mutterCursorRef.current % pool.length]!;
          mutterCursorRef.current += 1;
          const mood =
            slot.status === 'running' && (slot.quietSeconds ?? 0) * 1000 >= quietAfterMs
              ? 'quietMutter'
              : slot.status === 'running' || slot.status === 'merging'
                ? 'workingMutter'
                : slot.status === 'failed' || slot.status === 'held' || slot.status === 'merge-failed'
                  ? 'errorMutter'
                  : slot.status === 'done'
                    ? 'doneMutter'
                    : 'idleMutter';
          const line = pickDialogue(slot.agent, mood, lastBubbleTextRef.current.get(slot.agent));
          pushBubble(slot.agent, line, 3800, ts, 0);
          setNow(ts);
        }
        schedule();
      }, delayMs);
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [collapsed, slots.length > 0,visible]);

  // Prune expired bubbles, celebration states, and poke hops.
  useEffect(() => {
    if (!hasTransient) return;
    setBubbles((prev) => {
      const entries = Object.entries(prev).filter(([, v]) => v.expiresAt > now);
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    });
    setCelebrating((prev) => {
      const entries = Object.entries(prev).filter(([, until]) => until > now);
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    });
    setPokes((prev) => {
      const entries = Object.entries(prev).filter(([, v]) => v.until > now);
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    });
  }, [now, hasTransient]);

  const handlePoke = (agent: AgentId, status: DeskSlot['status']) => {
    const ts = Date.now();
    const last = lastPokeAtRef.current.get(agent) ?? 0;
    if (ts - last < 320) return;
    lastPokeAtRef.current.set(agent, ts);

    const history = [...(pokeTimesRef.current.get(agent) ?? []).filter((t) => ts - t < 1600), ts];
    pokeTimesRef.current.set(agent, history);
    const isSpam = history.length >= 3;
    if (isSpam) pokeTimesRef.current.set(agent, []);

    const kind: 'hop' | 'spam' = isSpam ? 'spam' : 'hop';
    setPokes((prev) => ({
      ...prev,
      [agent]: { kind, nonce: (prev[agent]?.nonce ?? 0) + 1, until: ts + (isSpam ? 1800 : 1400) },
    }));

    const mood = isSpam
      ? 'spam'
      : status === 'running' || status === 'merging'
        ? 'workingPoke'
        : status === 'done'
          ? 'donePoke'
          : status === 'failed' || status === 'held' || status === 'merge-failed'
            ? 'errorPoke'
            : 'idlePoke';

    if (status === 'done' && !isSpam) {
      setCelebrating((prev) => ({ ...prev, [agent]: ts + 2600 }));
    }

    const line = pickDialogue(agent, mood, lastBubbleTextRef.current.get(agent));
    pushBubble(agent, line, isSpam ? 2400 : 2200, ts, 3);
    setNow(ts);
  };

  if (!slots.length) return null;

  const latestHandoff = slots.find((s) => s.status === 'running' && s.lastHandoff)?.lastHandoff;
  // A restored interruption needs attention, but isn't a running job or an open approval.
  const waiting = team?.filter(s => s.activities?.some(row => row.waiting && !row.interrupted)).length;
  const interrupted = team?.filter(s => s.activities?.some(row => row.interrupted)).length;
  const headerSummary = team
    ? [activeWorkersCount && (activeWorkersCount===1 ? tr("1 位正在工位工作") : tr("{0} 位正在工位工作",activeWorkersCount)), waiting && tr("{0} 位等待中",waiting),
        interrupted && tr("{0} 位有中断记录",interrupted)].filter(Boolean).join(' · ') ||
      (team.length === 1 ? tr("1 位成员") : tr("{0} 位成员", team.length))
    : activeWorkersCount
    ? activeWorkersCount === 1 ? tr("1 位正在工位工作") : tr("{0} 位正在工位工作", activeWorkersCount)
    : doneWorkersCount === slots.length
      ? tr("全员已完成")
      : tr("{0}/{1} 位已完成", doneWorkersCount, slots.length);

  const summary = attention ? [attention,activeWorkersCount ? headerSummary : ''].filter(Boolean).join(' · ') : headerSummary;

  return (
    <section ref={frame}
      aria-label={tr("像素工位")}
      className="@container rounded-2xl bg-surface/70 border border-line overflow-hidden"
    >
      <div className="px-3 @[500px]:px-4 py-2 flex items-center flex-wrap gap-x-2 gap-y-1 text-[11.5px]">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1.5 font-medium text-ink hover:opacity-80 cursor-pointer"
        >
          <ChevronDown size={14} className={`text-ink-muted transition-transform ${collapsed ? '-rotate-90' : ''}`} />
          <Sparkles className="w-3.5 h-3.5 text-ink-muted" />
          <span className="whitespace-nowrap">{tr("像素工位")}</span>
          {collapsed && team && <span className="hidden @[490px]:flex items-center gap-1" aria-hidden="true">
            {team.slice(0, compact ? 3 : 6).map(s => <AgentSprite key={s.agent} agent={s.agent} state={s.visualState} size={22}/>)}
          </span>}
        </button>
        <span className="text-ink-secondary min-w-0 order-last basis-full @[480px]:order-none @[480px]:basis-auto @[480px]:flex-1 [overflow-wrap:anywhere]" title={summary}>{summary}</span>
        {latestHandoff && !collapsed ? (
          <div className="ml-2 hidden @[560px]:flex items-center">
            <PixelHandoffCue fromAgent={latestHandoff.fromAgent} toAgent={latestHandoff.toAgent} size={24} />
          </div>
        ) : null}
        {!collapsed && !compact && <span className={'ml-auto text-[10.5px] text-ink-muted truncate hidden '+(team?'@[820px]:inline':'@[560px]:inline')}>
          {team ? tr("点击成员名称定位，空闲时可新建会话") : tr("点击角色互动")}
        </span>}
        {team && <StudioActivities team={team}/>}
      </div>

      {!collapsed && (
        <div className={'border-t border-line/70 flex items-end [justify-content:safe_center] overflow-x-auto ' +
          (team ? 'px-3 pt-2 pb-2 gap-3 [@media(max-height:720px)]:[zoom:0.85]' : 'px-4 pt-3 pb-3 gap-4 sm:gap-6')}>
          {slots.map((slot, idx) => {
            const align: 'left' | 'center' | 'right' =
              slots.length > 1 && idx === 0
                ? 'left'
                : slots.length > 1 && idx === slots.length - 1
                  ? 'right'
                  : 'center';
            const activePoke = pokes[slot.agent];
            const bubble = bubbles[slot.agent];
            return (
              <PixelDesk
                key={slot.task ? JSON.stringify([slot.agent,slot.task.task.id,slot.request?.id]) : slot.destination ?? slot.agent}
                slot={slot}
                bubble={bubble && bubble.status === slot.status && bubble.locale === language() ? bubble.text : undefined}
                bubbleAlign={align}
                celebrating={!!celebrating[slot.agent]}
                pokeKind={activePoke?.kind}
                pokeNonce={activePoke?.nonce ?? 0}
                now={now}
                onPoke={() => !slot.task && (slot.status==='queued' || slot.status==='interrupted') ? slot.open() : slot.task && (slot.request || slot.waitLabel)
                  ? onSelectTask?.(slot.task.task.id) : handlePoke(slot.agent, slot.status)}
                onOpenTask={() => slot.task ? onSelectTask?.(slot.task.task.id) : slot.open()}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
