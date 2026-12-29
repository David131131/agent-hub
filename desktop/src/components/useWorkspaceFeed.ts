import { useCallback, useEffect, useRef, useState } from 'react';
import type { HubClient } from '../shared/client';
import type { WorkspaceState, WorkspaceUpdate } from '../shared/types';
import { applyProgress } from '../shared/desktop';
import { mergeWorkspace } from '../shared/workspace';
import { restoreChange } from '../shared/transcript';

type Sessions = Record<string, WorkspaceState>;

// IPC can deliver several ordered changes before a React paint. Keep the
// revision cursor in sync at event time, not in a deferred state updater.
export function useWorkspaceFeed(client: HubClient, effect: (update: WorkspaceUpdate) => void) {
  const [sessions, render] = useState<Sessions>({});
  const cache = useRef(sessions);
  const setSessions = useCallback((apply: (prev: Sessions) => Sessions) => {
    const next = apply(cache.current);
    if (next !== cache.current) {
      cache.current = next;
      render(next);
    }
  }, []);
  const event = useRef(effect);
  event.current = effect;
  useEffect(() => {
    let active = true;
    const refresh = new Map<string, Pick<WorkspaceUpdate, 'reason'> & { revision: number }>();
    const accept = (update: WorkspaceUpdate) => {
      if (!active || (cache.current[update.state.path]?.revision ?? -1) > update.state.revision) return;
      setSessions((prev) => mergeWorkspace(prev, update.state));
      event.current(update);
    };
    function sync(state: Omit<WorkspaceState, 'messages'>, reason: WorkspaceUpdate['reason']) {
      // Missing base after renderer wake-up or navigation. Read one fresh
      // snapshot. There is no replay of agent, review or approval commands.
      const path = state.path;
      const pending = refresh.has(path);
      refresh.set(path, { revision: state.revision, reason });
      if (pending) return;
      void (async () => {
        try {
          while (active) {
            const ticket = refresh.get(path)!;
            const rows = await client.getOpenWorkspaces(path);
            if (!active) return;
            const latest = refresh.get(path)!;
            const row = rows.find((r) => r.path === path);
            if (row && row.revision >= latest.revision) {
              accept({ state: row, reason: row.revision === latest.revision ? latest.reason : 'change' });
              break;
            }
            if (ticket === latest) break;
          }
        } catch {
          /* A later full snapshot can resynchronize after navigation. */
        } finally {
          refresh.delete(path);
        }
      })();
    }
    const full = client.onWorkspace(accept);
    const change = client.onTranscript?.((change) => {
      const previous = cache.current[change.state.path];
      if (previous && previous.revision >= change.state.revision) return;
      const snapshot = restoreChange(previous, change);
      if (snapshot) accept(snapshot);
      else sync(change.state, change.reason);
    });
    const progress = client.onProgress?.((row) => {
      const current = cache.current[row.path];
      if (current && current.revision >= row.revision) return;
      if (
        client.onTranscript &&
        (current?.conversationId !== row.conversationId || current.revision + 1 !== row.revision)
      )
        return sync(row, 'change');
      setSessions((prev) => applyProgress(prev, row));
    });
    return () => {
      active = false;
      full();
      change?.();
      progress?.();
    };
  }, [client, setSessions]);
  return { sessions, setSessions, cache };
}
