import { tr } from '../../i18n/index.js';
import { useEffect, useReducer, useRef } from 'react';
import { appendSelection, draftChanged, reviewDestination, type ReviewAppend } from '../../shared/reviewTransfer';
import type { ReviewSource } from '../../shared/consultations';
import type { WorkSession } from '../../shared/workSessions';
import { failure, type Channel } from './useWorkState';

type Edit = { value: string; timer?: ReturnType<typeof setTimeout>; error?: string };

// One editor per mounted work channel. A project name or a display name is never an address.
type Editor = {
  key: string;
  text: (session: WorkSession) => string;
  save: (action: ReviewAppend, live: () => boolean) => Promise<void>;
};
const editors = new WeakMap<Channel['change'], Editor>();

export async function returnToDraft(
  channel: Channel,
  source: ReviewSource,
  topicId: string,
  messageId: string,
  text: string,
  live: () => boolean,
) {
  const state = channel.current.current;
  const editor = editors.get(channel.change);
  if (!state || !channel.ready || !editor || editor.key !== source.projectKey)
    throw Error(tr("原工作草稿尚未就绪，请刷新后再试。"));
  const session = reviewDestination(state, source);
  const expectedDraft = editor.text(session);
  await editor.save(
    {
      type: 'appendReview',
      projectKey: state.projectKey,
      id: session.id,
      topicId,
      messageId,
      candidateId: source.candidateId,
      head: source.head,
      fingerprint: source.fingerprint,
      expectedDraft,
      text,
    },
    () => live() && editors.get(channel.change) === editor,
  );
}

export function useWorkDrafts(projectKey: string, change: Channel['change']) {
  const edits = useRef(new Map<string, Edit>()).current;
  const writes = useRef(new Map<string, Promise<void>>()).current;
  const appending = useRef(new Map<string, Promise<void>>()).current;
  const [, redraw] = useReducer((n) => n + 1, 0);
  const mounted = useRef(false);

  // Keep edits ahead of incoming snapshots. An older write cannot clear a newer buffer.
  function flush(id: string): Promise<void> | undefined {
    const busy = appending.get(id);
    if (busy) return busy.then(() => flush(id));
    const edit = edits.get(id);
    if (!edit || (edit.timer == null && !edit.error)) return writes.get(id);
    clearTimeout(edit.timer);
    delete edit.timer;
    delete edit.error;
    const save = async () => {
      try {
        await change({ type: 'draft', projectKey, id, text: edit.value });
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
    writes.set(id, write);
    return write;
  }

  const text = (session: WorkSession) => edits.get(session.id)?.value ?? session.draft;

  async function save(action: ReviewAppend, live: () => boolean) {
    const { id, expectedDraft } = action;
    const next = appendSelection(expectedDraft, action.text);
    await flush(id);
    if (!live() || edits.has(id) || appending.has(id)) throw Error(edits.get(id)?.error || draftChanged);
    // Serialize manual edits that arrive between the main-process write and its reply.
    const write = change(action).then((result) => {
      const updated = result.sessions.find((s) => s.id === id);
      if (updated?.draft !== next) throw Error(tr("未能确认写入结果，请查看原工作草稿。"));
      const later = edits.get(id);
      if (later && !later.value.trimEnd().endsWith(action.text.trim())) {
        later.value = [later.value, action.text].filter(Boolean).join('\n\n');
        if (mounted.current) redraw();
      }
    });
    const barrier = write.catch(() => {}).finally(() => appending.delete(id));
    appending.set(id, barrier);
    await write;
  }

  useEffect(() => {
    mounted.current = true;
    const editor = { key: projectKey, text, save };
    editors.set(change, editor);
    return () => {
      mounted.current = false;
      if (editors.get(change) === editor) editors.delete(change);
      for (const id of edits.keys()) void flush(id);
    };
  }, [change, projectKey]);

  return {
    flush,
    error: (id: string) => edits.get(id)?.error,
    text,
    update(id: string, value: string) {
      clearTimeout(edits.get(id)?.timer);
      edits.set(id, { value, timer: setTimeout(() => void flush(id), 350) });
      redraw();
    },
  };
}

export type Drafts = ReturnType<typeof useWorkDrafts>;
