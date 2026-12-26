import { trackEdits } from '../../../src/core/journal.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { activityLabel, type ToolAction } from '../../../src/core/toolProgress.js';
import type { WorkRound } from '../../src/shared/workSessions.js';

type Live = NonNullable<WorkRound['live']>;

// One observer per round, scoped to the validated writable checkout. No timers
// infer progress. The final Git diff alone supplies the file list.
export function workProgress(round: WorkRound, signal: AbortSignal, notify: () => void) {
  let stopWatch: (() => void) | undefined;
  let lastNotice = 0;
  let lastToolNotice = 0;
  const active = () => !signal.aborted && !round.ended && round.phase !== 'stopping';
  function step(message: string) {
    if (!active()) return;
    if (round.activity.at(-1) !== message) round.activity = [...round.activity, message].slice(-24);
    round.message = message;
    notify();
  }
  function clear() {
    // trackEdits may flush queued events on close. Retire this observation
    // first so a previous call cannot update an assistance or approval wait.
    delete round.live;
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
      try {
        assertProject(cwd, key);
        // Uses native directory events on macOS/Windows and shallow events
        // elsewhere. Never enumerate directories or retain transient names.
        stopWatch = trackEdits(cwd, () => {
          if (!active() || round.phase !== 'running' || round.live !== live || round.awaitingApproval) return;
          try {
            assertProject(cwd, key);
          } catch {
            const stop = stopWatch;
            stopWatch = undefined;
            stop?.();
            return;
          }
          observed(live, 'lastFileAt');
        });
      } catch {
        // Directory observation is optional. Dispatch and delivery have
        // independent mandatory ownership checks.
      }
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
        if (!label || !executing(label)) return;
        const now = Date.now();
        round.lastToolAt = now;
        if (label !== round.activity.at(-1) || now < lastToolNotice || now - lastToolNotice >= 5000) {
          lastToolNotice = now;
          step(label);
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
