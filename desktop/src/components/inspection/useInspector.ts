import { useCallback, useEffect, useRef, useState } from 'react';
import { sameSession, type Inspection } from './model';
import type { DraftDock } from './ContinueHere';
import type { ActionDock } from './RoundActions';

export function useInspector(scope: string, dir?: string) {
  const [request, set] = useState<{ scope: string; target: Inspection; number: number }>();
  const [progress, progressDock] = useState<import('../workSessions/WorkScene').ActivityDock|null>(null);
  const [slot, dock] = useState<ActionDock | null>(null);
  const [draftSlot, draftDock] = useState<DraftDock | null>(null);
  const revision = useRef(0);
  const active = useRef<Inspection | null>(null);
  const close = useCallback(() => set(undefined), []);
  useEffect(() => {
    set((old) => (old?.scope === scope ? old : undefined));
  }, [scope]);
  const open = useCallback(
    (target: Inspection) => {
      if (!dir || dir !== target.dir) return;
      set({ scope, target, number: ++revision.current });
    },
    [scope, dir],
  );
  const follow = useCallback((t: Inspection | null) => {
    active.current = t;
    set((old) => {
      if (!old || !t || !sameSession(old.target, t)) return;
      if (old.target.group && old.target.combinationKey !== t.combinationKey) return;
      if (old.target.live && t.kind==='work' && old.target.runId!==t.runId) return;
      // A running round acquiring its first result is the same task.
      if (old.target.live && t.kind==='work' && old.target.runId===t.runId && (!old.target.head || old.target.head===t.head)) {
        return {...old,target:t};
      }
      // When a candidate advances, never retarget a pinned inspection silently.
      if (
        t.kind === 'work' &&
        (old.target.candidateId !== t.candidateId || (old.target.runId === t.runId && old.target.head !== t.head))
      )
        return;
      return old;
    });
  }, []);
  const selection = request?.scope === scope ? request : undefined;
  return {
    selection,
    progress: selection ? progress : null,
    progressDock,
    draftSlot: selection ? draftSlot : null,
    draftDock,
    open,
    close,
    follow,
    active,
    slot: selection ? slot : null,
    dock,
  };
}
