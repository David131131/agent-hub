import { tr } from '../../i18n/index.js';
import { useEffect, useReducer, useRef } from 'react';
import type { ConsultationTopic } from '../../shared/consultations';
import type { Change } from './useConsultations';

type Draft = {
  text: string;
  timer?: ReturnType<typeof setTimeout>;
  error?: string;
};

// Keep a small, window-local set of picked files when switching projects.
// Eviction or a restart leaves only the re-selection notice, never a disk copy.
const selections=new Map<string,Map<string,File[]>>();
function retain(projectKey:string,files:Map<string,File[]>) {
  if(!files.size){ selections.delete(projectKey); return; }
  selections.delete(projectKey);
  selections.set(projectKey,files);
  while(selections.size>6)selections.delete(selections.keys().next().value!);
}

// Serialize writes per topic so a late autosave cannot reinstate a sent draft.
export function useDrafts(projectKey: string, change: Change) {
  const [, redraw] = useReducer(n => n + 1, 0);
  const edits = useRef(new Map<string, Draft>()).current;
  const pending = useRef(new Map<string, Promise<void>>()).current;
  const files = useRef(selections.get(projectKey) ?? new Map<string, File[]>()).current;
  const alive = useRef(false);

  function flush(id: string): Promise<void> | undefined {
    const edit = edits.get(id);
    if (!edit || (edit.timer == null && !edit.error)) return pending.get(id);
    clearTimeout(edit.timer);
    delete edit.timer;
    delete edit.error;
    const save = async () => {
      try {
        await change({ type: 'draft', projectKey, id, text: edit.text });
        if (edits.get(id) === edit) edits.delete(id);
      } catch (e) {
        edit.error = (e as Error).message || tr("请重试");
      }
    };
    const previous = pending.get(id);
    const saving = (previous ? previous.then(save) : save()).finally(() => {
      if (pending.get(id) === saving) pending.delete(id);
      if (alive.current) redraw();
    });
    pending.set(id, saving);
    return saving;
  }

  function update(id: string, text: string) {
    clearTimeout(edits.get(id)?.timer);
    edits.set(id, { text, timer: setTimeout(() => void flush(id), 350) });
    redraw();
  }

  function clear(id: string) {
    clearTimeout(edits.get(id)?.timer);
    edits.delete(id);
    files.delete(id);
    retain(projectKey,files);
    if (alive.current) redraw();
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const id of edits.keys()) void flush(id);
    };
  }, [projectKey, change]);

  return {
    update, flush, clear, files, edits,
    text: (topic: ConsultationTopic) => edits.get(topic.id)?.text ?? topic.draft,
    attach(id: string, selection: File[]) {
      if (selection.length) files.set(id, selection);
      else files.delete(id);
      retain(projectKey,files);
      redraw();
    },
  };
}

export type Drafts = ReturnType<typeof useDrafts>;
