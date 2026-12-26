import { watchCheckout } from './checkoutActivity.js';
import { activityLabel, type ToolAction } from '../../../src/core/toolProgress.js';
import type { WorkRound } from '../../src/shared/workSessions.js';

type Live = NonNullable<WorkRound['live']>;

// One observer per round, scoped to the validated writable checkout. No timers
// infer progress. The final Git diff alone supplies the file list.
export function workProgress(round: WorkRound, signal: AbortSignal, notify: () => void) {
  let stopWatch: (() => void) | undefined;
  let lastNotice = 0;
  let lastToolNotice: number | undefined;
  let pendingTool: NodeJS.Timeout | undefined;
  const active = () => !signal.aborted && !round.ended && round.phase !== 'stopping';
  function step(message: string, announce = true) {
    if (!active()) return;
    if (round.activity.at(-1) !== message) round.activity = [...round.activity, message].slice(-24);
    round.message = message;
    if (announce) notify();
  }
  function clear() {
    // Retire this observation before closing its resources. A previous
    // call must not update an assistance or approval wait.
    delete round.live;
    clearTimeout(pendingTool);
    pendingTool = undefined;
    lastToolNotice = undefined;
    const stop = stopWatch;
    stopWatch = undefined;
    stop?.();
  }
  function stage(name: Live['stage'], message?: string) {
    if (!active()) return;
    if (round.live?.stage !== name) {
      clear();
      round.live = { stage: name, since: Date.now() };
    }
    if (message) step(message);
  }
  function observed(live: Live, field: 'lastOutputAt' | 'lastFileAt') {
    const first = live[field] === undefined;
    const now = Date.now();
    live[field] = now;
    if (first || now < lastNotice || now - lastNotice >= 5000) {
      lastNotice = now;
      if (first && field === 'lastFileAt') step('工作目录有文件活动');
      else if (first && round.message === '原生成员进程已启动') step('已收到成员输出');
      else notify();
    }
  }
  function observe(cwd: string, key: string) {
    function executing(message: string) {
      if (!active() || round.phase !== 'running' || round.awaitingApproval) return;
      if (round.live?.stage === 'executing') return round.live;
      if (round.live?.stage !== 'dispatching') return;
      stage('executing', message);
      const live = round.live;
      if (!live || !active()) return;
      stopWatch = watchCheckout(cwd, key, () => {
        if (!active() || round.phase !== 'running' || round.live !== live || round.awaitingApproval) return;
        observed(live, 'lastFileAt');
      });
      return live;
    }
    return {
      onProcess(event: 'spawn' | 'output') {
        const live = executing(event === 'spawn' ? '原生成员进程已启动' : '已收到成员输出');
        if (live && event === 'output') observed(live, 'lastOutputAt');
      },
      onOutput(_chunk: string, _stream: 'stdout' | 'stderr', tool?: ToolAction) {
        // Free text and arbitrary JSON are never a tool event.
        const label = tool && activityLabel(tool);
        if (!label) return;
        const live = executing(label);
        if (!live) return;
        const now = Date.now();
        round.lastToolAt = now;
        const changed = label !== round.activity.at(-1);
        // A single packet can contain hundreds of rapid tool changes. Keep
        // the bounded history, but announce at most one snapshot per second.
        step(label, false);
        const age = lastToolNotice === undefined ? Infinity : now - lastToolNotice;
        if (age < 0 || age >= (changed ? 1000 : 5000)) {
          clearTimeout(pendingTool);
          pendingTool = undefined;
          lastToolNotice = now;
          notify();
        } else if (changed && !pendingTool) {
          pendingTool = setTimeout(() => {
            pendingTool = undefined;
            if (!active() || round.live !== live || round.phase !== 'running') return;
            lastToolNotice = Date.now();
            notify();
          }, 1000 - age).unref();
        }
      },
    };
  }
  stage('preparing');
  signal.addEventListener('abort', clear, { once: true });
  return {
    step, stage, clear, observe,
    dispose() {
      signal.removeEventListener('abort', clear);
      clear();
    },
  };
}
