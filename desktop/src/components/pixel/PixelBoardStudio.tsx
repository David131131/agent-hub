import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import type { AgentId, LiveTaskRecord, LiveTaskStatus } from '../../shared/types';
import { isWaiting, quietAfterMs } from '../taskProgress';
import { requestSummary, type Card } from '../assistance/displayState';
import { pickDialogue } from './dialogue';
import { PixelDesk } from './PixelDesk';
import { PixelHandoffCue } from './PixelStage';
import { findNewlyCompletedAgents, findNewlyStartedAgents, studioSlotsForTasks } from './studioState';

const COLLAPSED_KEY = 'agent-hub-studio-collapsed';
const MAX_BUBBLES = 2;

interface BubbleEntry {
  text: string;
  at: number;
  expiresAt: number;
  priority: number;
}

interface PokeEntry {
  kind: 'hop' | 'spam';
  nonce: number;
  until: number;
}

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function PixelBoardStudio({
  tasks,
  requests,
  waitReason,
  onSelectTask,
}: {
  tasks: LiveTaskRecord[];
  requests?: Map<string,Card>;
  waitReason?: (task: LiveTaskRecord) => string | undefined;
  onSelectTask: (taskId: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(loadCollapsed);
  const [now, setNow] = useState(Date.now);
  const [bubbles, setBubbles] = useState<Record<string, BubbleEntry>>({});
  const [celebrating, setCelebrating] = useState<Record<string, number>>({});
  const [pokes, setPokes] = useState<Record<string, PokeEntry>>({});
  const prevStatusesRef = useRef<Map<AgentId, LiveTaskStatus> | null>(null);
  const lastBubbleTextRef = useRef<Map<AgentId, string>>(new Map());
  const pokeTimesRef = useRef<Map<AgentId, number[]>>(new Map());
  const lastPokeAtRef = useRef<Map<AgentId, number>>(new Map());
  const mutterCursorRef = useRef(0);
  const slotsRef = useRef<ReturnType<typeof studioSlotsForTasks>>([]);
  const bubblesRef = useRef<Record<string, BubbleEntry>>({});

  const slots = useMemo(() => studioSlotsForTasks(tasks, now, waitReason,requests), [tasks, now, waitReason,requests]);
  slotsRef.current = slots;
  bubblesRef.current = bubbles;

  const anyRunning = slots.some((s) => s.status === 'running' || s.status === 'merging');
  const activeWorkersCount = slots.filter(s => s.activeCount>0).length;
  const controlled = tasks.filter(task => !requests?.has(task.task.id) && isWaiting(task)).length;
  const attention = [requestSummary([...new Set(requests?.values())]), controlled ? controlled + ' 项暂停或等待' : ''].filter(Boolean).join(' · ');
  const doneWorkersCount = slots.filter((s) => s.status === 'done').length;

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage errors.
    }
  }, [collapsed]);

  // 1s clock while tasks are active or transient bubbles/celebrations exist
  const hasTransient =
    Object.keys(bubbles).length > 0 || Object.keys(celebrating).length > 0 || Object.keys(pokes).length > 0;
  useEffect(() => {
    if (!anyRunning && !hasTransient) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [anyRunning, hasTransient]);

  const pushBubble = (agent: AgentId, text: string, durationMs: number, ts = Date.now(), priority = 1) => {
    lastBubbleTextRef.current.set(agent, text);
    setBubbles((prev) => {
      const next: Record<string, BubbleEntry> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.expiresAt > ts && k !== agent) next[k] = v;
      }
      next[agent] = { text, at: ts, expiresAt: ts + durationMs, priority };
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

    prevStatusesRef.current = new Map(slots.map((s) => [s.agent, s.status]));
  }, [slots]);

  // Slow, cozy ambient muttering loop ("碎碎念"), priority 0 so pokes/done/start always win.
  useEffect(() => {
    if (collapsed || !slots.length || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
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
  }, [collapsed, slots.length > 0]);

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

  const handlePoke = (agent: AgentId, status: LiveTaskStatus) => {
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
  const headerSummary = activeWorkersCount
    ? `${activeWorkersCount} 位正在工位工作`
    : doneWorkersCount === slots.length
      ? '全员已完成'
      : `${doneWorkersCount}/${slots.length} 位已完成`;

  return (
    <section
      aria-label="像素工位"
      className="rounded-2xl bg-surface/70 border border-line overflow-hidden"
    >
      <div className="px-4 py-2 flex items-center gap-2 text-[11.5px]">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1.5 font-medium text-ink hover:opacity-80 cursor-pointer"
        >
          <ChevronDown size={14} className={`text-ink-muted transition-transform ${collapsed ? '-rotate-90' : ''}`} />
          <Sparkles className="w-3.5 h-3.5 text-ink-muted" />
          <span>像素工位</span>
        </button>
        <span className="text-ink-muted truncate">{attention ? [attention, activeWorkersCount ? headerSummary : ''].filter(Boolean).join(' · ') : headerSummary}</span>
        {latestHandoff && !collapsed ? (
          <div className="ml-2 hidden sm:flex items-center">
            <PixelHandoffCue fromAgent={latestHandoff.fromAgent} toAgent={latestHandoff.toAgent} size={24} />
          </div>
        ) : null}
        <span className="ml-auto text-[10.5px] text-ink-muted hidden sm:inline">轻戳角色互动</span>
      </div>

      {!collapsed && (
        <div className="px-4 pt-3 pb-3 border-t border-line/70 flex items-end [justify-content:safe_center] gap-4 sm:gap-6 overflow-x-auto">
          {slots.map((slot, idx) => {
            const align: 'left' | 'center' | 'right' =
              slots.length > 1 && idx === 0
                ? 'left'
                : slots.length > 1 && idx === slots.length - 1
                  ? 'right'
                  : 'center';
            const activePoke = pokes[slot.agent];
            return (
              <PixelDesk
                key={slot.agent}
                slot={slot}
                bubble={bubbles[slot.agent]?.text}
                bubbleAlign={align}
                celebrating={!!celebrating[slot.agent]}
                pokeKind={activePoke?.kind}
                pokeNonce={activePoke?.nonce ?? 0}
                now={now}
                onPoke={() => slot.request || slot.waitLabel ? onSelectTask(slot.task.task.id) : handlePoke(slot.agent, slot.status)}
                onOpenTask={() => onSelectTask(slot.task.task.id)}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
