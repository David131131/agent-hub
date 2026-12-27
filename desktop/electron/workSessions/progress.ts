import { legalPart } from '../editor/paths.js';
import { observeChecks } from './validationMonitor.js';
import type { NativeCheckEvent } from '../../../src/core/validationPolicy.js';
import { watchCheckout } from './checkoutActivity.js';
import { activityLabel, type ToolAction } from '../../../src/core/toolProgress.js';
import type { WorkRound } from '../../src/shared/workSessions.js';

type Live = NonNullable<WorkRound['live']>;

// Transient file names are strictly local to the live editor. They never
// enter a WorkRound, an event payload, model context, logs or disk history.
type Observed = { root: string; key: string; files: string[] };
const activeFiles = new WeakMap<WorkRound, Observed>();
export function observedCheckout(round: WorkRound) {
  return activeFiles.get(round);
}
// A clock jump alone is not evidence of sleep. The desktop host invokes
// this only for the OS suspend event. Never restart a member or infer cost.
const onSleep = new Set<() => void>();
export function noteWorkSuspension() {
  for (const note of onSleep) {
    try { note(); } catch { /* a disposed window cannot affect other rounds */ }
  }
}

function codePath(name: string) {
  return name.length <= 512 && /\.(?:[mc]?[tj]sx?|py|go|rs|c|cpp|hpp|h|cs|java|swift|rb|php|kt|sh|html?|css|scss|vue|svelte|md|json|yaml|yml|toml|sql|txt)$/i.test(name)
    && name.split('/').every(legalPart);
}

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
    activeFiles.delete(round);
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
  let observer: ReturnType<typeof observeChecks> | undefined;
  function resetValidation() { observer?.reset(); }
  function observe(cwd: string, key: string, observeRepeats = false) {
    const checks = observeChecks(round, observeRepeats, notify);
    observer = checks;
    function executing(message: string) {
      if (!active() || round.phase !== 'running' || round.awaitingApproval) return;
      if (round.live?.stage === 'executing') return round.live;
      if (round.live?.stage !== 'dispatching') return;
      checks.reset();
      stage('executing', message);
      const live = round.live;
      if (!live || !active()) return;
      const files: Observed = {root: cwd, key, files: []};
      activeFiles.set(round, files);
      stopWatch = watchCheckout(cwd, key, (names = []) => {
        if (!active() || round.phase !== 'running' || round.live !== live || round.awaitingApproval) return;
        const latest = names.filter(codePath).reverse();
        if (latest.length) files.files = [...new Set([...latest, ...files.files])].slice(0, 16);
        checks.reset();
        observed(live, 'lastFileAt');
      }, checks);
      return live;
    }
    return {
      onProcess(event: 'spawn' | 'output') {
        const live = executing(event === 'spawn' ? '原生成员进程已启动' : '已收到成员输出');
        if (live && event === 'output') observed(live, 'lastOutputAt');
      },
      onNativeCheck(event: NativeCheckEvent) {
        if (active() && observer === checks && round.live?.stage === 'executing') checks.complete(event);
      },
      onOutput(_chunk: string, _stream: 'stdout' | 'stderr', tool?: ToolAction) {
        // Free text and arbitrary JSON are never a tool event.
        if (observer !== checks) return;
        const label = tool && activityLabel(tool);
        if (!label) return;
        const live = executing(label);
        if (!live) return;
        const now = Date.now();
        checks.tool(tool!);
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
  function suspended() {
    if (!active() || !round.validation) return;
    round.validation.sleepObserved = true;
    // Do not connect two consecutive observations across an unobserved gap.
    resetValidation();
  }
  function stop() {
    onSleep.delete(suspended);
    clear();
  }
  stage('preparing');
  if (!signal.aborted) onSleep.add(suspended);
  signal.addEventListener('abort', stop, { once: true });
  return {
    step, stage, clear, observe, resetValidation,
    dispose() {
      signal.removeEventListener('abort', stop);
      stop();
    },
  };
}
