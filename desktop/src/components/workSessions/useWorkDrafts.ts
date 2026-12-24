import { useEffect, useReducer, useRef } from 'react';
import type { WorkSession } from '../../shared/workSessions';
import { failure, type Channel } from './useWorkState';

type Edit = { value: string; timer?: ReturnType<typeof setTimeout>; error?: string };

export function useWorkDrafts(projectKey: string, change: Channel['change']) {
  const edits = useRef(new Map<string, Edit>()).current;
  const writes = useRef(new Map<string, Promise<void>>()).current;
  const [, redraw] = useReducer(n => n + 1, 0);
  const mounted = useRef(false);

  // Keep edits ahead of incoming snapshots. An older write cannot clear a newer buffer.
  function flush(id: string) {
    const edit = edits.get(id);
    if (!edit || (edit.timer == null && !edit.error)) return writes.get(id);
    clearTimeout(edit.timer);
    delete edit.timer;
    delete edit.error;
    const save = async () => {
      try {
        await change({type:'draft', projectKey, id, text:edit.value});
        if (edits.get(id) === edit) edits.delete(id);
      } catch (e) {
        edit.error = failure(e);
      }
    };
    const prior = writes.get(id);
    const write = (prior ? prior.then(save) : save()).finally(() => {
      if (writes.get(id) === write) writes.delete(id);
      if (mounted.current) redraw();
    });
    writes.set(id,write);
    return write;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const id of edits.keys()) void flush(id);
    };
  }, [change, projectKey]);

  return {
    flush,
    error: (id: string) => edits.get(id)?.error,
    text: (session: WorkSession) => edits.get(session.id)?.value ?? session.draft,
    update(id: string, value: string) {
      clearTimeout(edits.get(id)?.timer);
      edits.set(id, {value, timer:setTimeout(() => void flush(id), 350)});
      redraw();
    },
  };
}

export type Drafts = ReturnType<typeof useWorkDrafts>;
