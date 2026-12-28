import { createValidationProgress } from '../../../src/core/validationProgress/index.js';
import type { NativeCheckEvent } from '../../../src/core/validationPolicy.js';
import type { WorkRound } from '../../src/shared/workSessions.js';
import type { ToolAction } from '../../../src/core/toolProgress.js';

// One instance per process observation. A count is not evidence of a loop.
// Only paired command starts/completions, with no intervening progress, qualify.
export function observeChecks(round: WorkRound, enabled: boolean, notify: () => void) {
  const summary = round.validation;
  const detector = createValidationProgress({
    mode: summary?.mode ?? 'native',
    repeatExpected: !enabled,
  });
  let pending = false;
  let watched = false;
  let instruction = round.guidance?.at(-1);
  function reset() {
    pending = false;
    detector.reset();
    if (summary?.repeat) {
      const visible = summary.repeat.level !== 'observe';
      delete summary.repeat;
      if (visible) notify();
    }
  }
  function current() {
    if (instruction !== round.guidance?.at(-1)) {
      instruction = round.guidance?.at(-1);
      reset();
    }
    return round.phase === 'running' && !round.awaitingApproval && !round.ended &&
      round.live?.stage === 'executing' && !round.guidance?.some(g=>g.status==='sending');
  }
  return {
    reset,
    watch(available: boolean) {
      watched = available;
      if (!watched) reset();
    },
    tool(action: ToolAction) {
      if (!current() || pending || action !== 'command') reset();
      pending = action === 'command' && current();
    },
    complete(event: NativeCheckEvent) {
      if (!summary || !current() || !pending) return reset();
      pending = false;
      if (!event || !['test','typecheck','build','lint'].includes(event.kind) ||
        !['passed','failed'].includes(event.result) || !/^[a-f0-9]{64}$/.test(event.key)) return reset();
      summary.checks++;
      if (!watched || !enabled) return;
      const before = summary.repeat?.level;
      const next = detector.record(event,Date.now());
      if (next) summary.repeat = next;
      else delete summary.repeat;
      if (before !== next?.level && [before,next?.level].some(level => level === 'repeat' || level === 'wrap')) notify();
    },
  };
}
