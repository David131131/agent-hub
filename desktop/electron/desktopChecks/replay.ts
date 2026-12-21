import { setTimeout as delay } from 'node:timers/promises';
import type { DesktopCase, DesktopCheck, DesktopStep } from '../../src/shared/desktopChecks.js';
import type { TrialSessions } from '../trialSessions.js';
import type { DesktopCheckCenter } from './center.js';
import { desktopPlan } from './schema.js';

// Preserve order, dependencies and the original assertions. An isolated
// failure may depend on every preceding action, even an earlier assertion.
export function replaySteps(steps: DesktopStep[], selected: number[]): DesktopCase[] {
  if (
    !Array.isArray(steps) ||
    !Array.isArray(selected) ||
    selected.length > steps.length ||
    new Set(selected).size !== selected.length
  )
    throw Error('请选择原报告中的失败项。');
  const plan = desktopPlan.parse(
    steps.map(({ action, target, expected }) => ({
      action,
      ...(target === undefined ? {} : { target }),
      ...(expected === undefined ? {} : { expected }),
    })),
  );
  for (const index of selected) {
    if (!Number.isInteger(index) || index < 0 || index >= steps.length || steps[index].state !== 'failed')
      throw Error('只能选择原报告中已失败的步骤。');
  }
  return selected.length ? plan.slice(0, Math.max(...selected) + 1) : plan;
}

export interface ReplayOptions {
  dir: string;
  runId: string;
  steps: DesktopCase[];
  capture: boolean;
  signal: AbortSignal;
  validate(): Promise<void>;
}

type Trials = Pick<TrialSessions, 'startDesktopReplay' | 'status' | 'stop'>;
type Checks = Pick<DesktopCheckCenter, 'start' | 'control' | 'status'>;

// A report can reach a terminal phase just before the asynchronous window
// handoff and process/profile cleanup finish. Let the coordinator await both.
const closing = new Map<string, Promise<void>>();
export async function waitReplayClosed(check: DesktopCheck): Promise<void> {
  await closing.get(check.id);
}

// Return the center's live report once the trial has a bound window. Keep
// ownership of only this trial ID, including during manual control.
export async function startReplay(trials: Trials, center: Checks, options: ReplayOptions): Promise<DesktopCheck> {
  const { dir, runId, capture, signal } = options;
  if (!dir || !runId || typeof capture !== 'boolean') throw Error('需要可核验的新候选版本。');
  const steps = desktopPlan.parse(options.steps);
  const validate = async () => {
    signal.throwIfAborted();
    await options.validate();
    signal.throwIfAborted();
  };
  await validate();
  signal.throwIfAborted();
  const { id: runtimeId } = trials.startDesktopReplay({ dir, runId }, validate);
  let checkId: string | undefined;
  let cleanup: Promise<void> | undefined;
  let notifyClosed: (() => void) | undefined;
  function release() {
    signal.removeEventListener('abort', abort);
    return (cleanup ??= (async () => {
      try {
        if (checkId && center.status(checkId).endedAt === undefined) await center.control(checkId, 'stop');
      } catch {
        /* An invalidated project can already have forgotten this check. */
      } finally {
        try {
          await trials.stop(runtimeId);
        } finally {
          if (checkId) closing.delete(checkId);
          notifyClosed?.();
        }
      }
    })());
  }
  function abort() {
    void release().catch(() => {});
  }
  signal.addEventListener('abort', abort, { once: true });
  async function monitor(id: string) {
    try {
      let last = Date.now();
      while (!signal.aborted && center.status(id).endedAt === undefined) {
        if (trials.status(runtimeId).phase !== 'running') break;
        // Also guard a pending approval or a long manual handoff.
        if (Date.now() - last >= 1200) {
          await validate();
          last = Date.now();
        }
        await delay(100, undefined, { signal });
      }
    } finally {
      await release();
    }
  }
  try {
    let waiting: number | undefined;
    let last = Date.now();
    for (;;) {
      signal.throwIfAborted();
      const state = trials.status(runtimeId);
      if (state.logs.some((line) => /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/i.test(line)))
        throw Error('复验副本缺少其他运行依赖。只会复制 Electron，请先检查构建结果或手动试运行。');
      if (['failed', 'exited', 'stopped', 'stopping'].includes(state.phase))
        throw Error(state.error || '候选应用未就绪就已退出，原候选已保留。');
      if (state.phase === 'running') {
        if (state.window === 'ready') break;
        waiting ??= Date.now();
        if (state.window === 'manual' || Date.now() - waiting >= 15000)
          throw Error('无法确认候选应用的唯一窗口，请检查依赖和本地页面，或改用手动试运行。');
      }
      if (Date.now() - last >= 1200) {
        await validate();
        last = Date.now();
      }
      await delay(80, undefined, { signal });
    }
    await validate();
    signal.throwIfAborted();
    const report = center.start({ dir, runId, runtimeId, steps, capture });
    checkId = report.id;
    closing.set(
      checkId,
      new Promise<void>((resolve) => {
        notifyClosed = resolve;
      }),
    );
    void monitor(checkId).catch(() => {
      /* release runs even after abort or loss of the report. */
    });
    return report;
  } catch (error) {
    await release();
    throw error;
  }
}
