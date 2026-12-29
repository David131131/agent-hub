import { tr } from '../../i18n/index.js';
import type { AgentId, LiveTaskRecord, LiveTaskStatus } from '../../shared/types.js';
import type { WorkRound } from '../../shared/workSessions.js';
import { preferred, requestStatus, type Card } from '../assistance/displayState.js';
import { controlWait, isWaiting, pendingRetry, silentFor, taskControl } from '../taskProgress.js';
import type { MascotVisualState } from './registry.js';

// A restored request may have lost its authorization. Only opening the
// original request can establish whether it is eligible for recovery.
export function deskRequestLabel(request: Card) {
  const status=requestStatus(request);
  if (request.phase==='interrupted') return tr("已中断");
  if (request.query.kind==='permission' && request.phase==='waiting' && status.tone==='warn')
    return tr("待授权");
  return status.label;
}

export interface StudioSlot {
  agent: AgentId;
  /** Primary representative task for clicking the desk label / tooltip. */
  task: LiveTaskRecord;
  /** Total tasks assigned to this agent in the current run. */
  totalTasks: number;
  /** Active concurrent task count while running/merging. */
  activeCount: number;
  doneCount: number;
  /** Visual state of the mascot character. */
  visualState: MascotVisualState;
  /** Whether the character sits behind the desk facing the monitor. */
  seated: boolean;
  /** Primary status driving desk monitor light & label. */
  status: LiveTaskStatus;
  /** Wait reason if queued behind dependencies/concurrency. */
  waitingText?: string;
  waitLabel?: string;
  request?: Card;
  requestCount?: number;
  /** Seconds since last output while running (used for quiet indicator). */
  quietSeconds?: number;
  /** Latest handoff involving this agent, if any. */
  lastHandoff?: { fromAgent: AgentId; toAgent: AgentId };
}

// Project members have a desk even when they have no plan task. Never invent
// a task ID, progress, or a log entry to render an idle member.
export interface DeskActivity {
  id: string;
  source: 'work'|'consult'|'board'|'lead';
  title: string;
  label: string;
  detail?: string;
  round?: WorkRound;
  runId?: string;
  requestId?: string;
  interrupted?: boolean;
  waiting: boolean;
  open: () => void;
}

export type MemberDesk = Omit<StudioSlot, 'task' | 'status'> & {
  task?: undefined;
  activities?: DeskActivity[];
  destination?: string;
  status: 'idle' | 'running' | 'queued' | 'interrupted';
  label: string;
  open: () => void;
};
export type DeskSlot = StudioSlot | MemberDesk;

const STATUS_PRIORITY: Record<LiveTaskStatus, number> = {
  running: 0,
  merging: 1,
  failed: 2,
  'merge-failed': 3,
  held: 4,
  queued: 5,
  done: 6,
  skipped: 7,
  cancelled: 8,
};

export function studioSlotsForTasks(
  tasks: LiveTaskRecord[],
  now = Date.now(),
  waitReason?: (task: LiveTaskRecord) => string | undefined,
  requests?: Map<string, Card>,
): StudioSlot[] {
  const byAgent = new Map<AgentId, LiveTaskRecord[]>();
  for (const rec of tasks) {
    const bucket = byAgent.get(rec.agent);
    if (bucket) bucket.push(rec);
    else byAgent.set(rec.agent, [rec]);
  }

  const slots: StudioSlot[] = [];
  for (const [agent, records] of byAgent.entries()) {
    const pending = [...new Set(records.flatMap((t) => requests?.get(t.task.id) ?? []))];
    const request = preferred(pending);
    const available = records.filter(t => !requests?.has(t.task.id) && !isWaiting(t));
    const sorted = available.sort((a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status]);
    const waiting = records.find(isWaiting);
    const primary = request ? records.find(t => requests?.get(t.task.id) === request)!
      : waiting && !['running', 'merging'].includes(sorted[0]?.status) ? waiting : sorted[0]!;
    const waitLabel = !request && isWaiting(primary) ? controlWait(primary) ?? tr("等待重试") : undefined;
    const activeCount = available.filter((r) => r.status === 'running' || r.status === 'merging').length;
    const doneCount = records.filter((r) => r.status === 'done').length;
    const hasError = records.some((r) => r.status === 'failed' || r.status === 'held' || r.status === 'merge-failed');
    const hasRunning = available.some((r) => r.status === 'running');
    const hasMerging = available.some((r) => r.status === 'merging');
    const hasQueued = records.some((r) => r.status === 'queued');

    let status: LiveTaskStatus = primary.status;
    let visualState: MascotVisualState = 'idle';
    let seated = false;

    if (request) {
      // A mixed desk surfaces its blocking task and reports independent workers separately.
      status = 'queued';
      visualState = requestStatus(request).tone === 'err' ? 'error' : 'thinking';
    } else if (waitLabel) {
      status = 'queued';
      visualState = 'thinking';
    } else if (hasRunning) {
      status = 'running';
      visualState = 'working';
      seated = true;
    } else if (hasMerging) {
      status = 'merging';
      visualState = 'merging';
      seated = false;
    } else if (hasError) {
      status = primary.status;
      visualState = 'error';
      seated = false;
    } else if (hasQueued) {
      status = 'queued';
      visualState = 'idle';
      seated = false;
    } else if (doneCount > 0) {
      status = 'done';
      visualState = 'done';
      seated = false;
    }

    const quiet = silentFor(primary, now, !!request);
    const quietSeconds = quiet === undefined ? undefined : Math.floor(quiet / 1000);
    const lastHandoffEntry = primary.handoffHistory?.at(-1);

    slots.push({
      agent,
      task: primary,
      totalTasks: records.length,
      activeCount,
      doneCount,
      visualState,
      seated,
      status,
      request,
      requestCount: pending.length,
      waitLabel,
      waitingText: request
        ? activeCount
          ? tr("另有 ") + activeCount + tr(" 项执行中")
          : request.query.question || primary.task.id
        : waitLabel ? taskControl(primary)?.reason || pendingRetry(primary)?.reason || primary.task.id
        : status === 'queued' && waitReason
          ? waitReason(primary)
          : undefined,
      quietSeconds,
      lastHandoff:
        !request && lastHandoffEntry
          ? { fromAgent: lastHandoffEntry.fromAgent, toAgent: lastHandoffEntry.toAgent }
          : undefined,
    });
  }

  return slots;
}

/**
 * Detect agents that just transitioned from active (`running`/`merging`/`queued`)
 * into `done` between two renders so we never spam celebration bubbles when
 * opening an already-finished historical run.
 */
export function findNewlyCompletedAgents(prev: ReadonlyMap<AgentId, DeskSlot['status']> | null, slots: DeskSlot[]): AgentId[] {
  if (!prev) return [];
  const celebrated: AgentId[] = [];
  for (const slot of slots) {
    const oldStatus = prev.get(slot.agent);
    if (
      slot.status === 'done' &&
      oldStatus !== undefined &&
      oldStatus !== 'done' &&
      oldStatus !== 'skipped' &&
      oldStatus !== 'cancelled'
    ) {
      celebrated.push(slot.agent);
    }
  }
  return celebrated;
}

/**
 * Detect agents that just stepped into `running` for the first time from `queued`.
 */
export function findNewlyStartedAgents(prev: ReadonlyMap<AgentId, DeskSlot['status']> | null, slots: DeskSlot[]): AgentId[] {
  if (!prev) return [];
  const started: AgentId[] = [];
  for (const slot of slots) {
    const oldStatus = prev.get(slot.agent);
    if (slot.status === 'running' && oldStatus !== undefined && oldStatus !== 'running') {
      started.push(slot.agent);
    }
  }
  return started;
}
