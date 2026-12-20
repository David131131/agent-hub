import { useCallback, useEffect, useRef, useState } from 'react';
import type { HubClient } from '../../shared/client';
import type { HelpResponse, HelpRecipient, WorkspaceState } from '../../shared/types';
import { identity, preferred, type Action, type Card } from './displayState';

export type Draft = {
  selection: number[];
  text: string;
  custom?: boolean;
  inactiveText?: string;
  file?: HelpResponse['file'];
};
const blank: Draft = { selection: [], text: '' };
export const hasInput = (draft: Draft) => !!(draft.selection.length || draft.text.trim() || draft.file);
const hasDraft = (draft: Draft) => hasInput(draft) || !!draft.inactiveText?.trim() || !!draft.custom;
const prefix = (s: WorkspaceState) => s.path + '\0' + s.conversationId + '\0';

export function useAssistance(client: HubClient, sessions: Record<string, WorkspaceState>, active: WorkspaceState) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Record<string, Action>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const locks = useRef(new Set<string>());
  const recovering = useRef(new Set<string>());
  const [focus, setFocus] = useState<{ key: string; id: string }>();
  const key = prefix(active);
  const cards: Card[] = active.requests ?? [];
  const card = cards.find((c) => identity(c) === selection[key]) ?? preferred(cards);
  const draftId = key + (card ? identity(card) : '');
  const draft = drafts[draftId] ?? blank;
  const select = useCallback((ws: WorkspaceState, target: Card) => {
    setSelection((old) => ({ ...old, [prefix(ws)]: identity(target) }));
    setFocus({ key: prefix(ws), id: target.id });
  }, []);

  // Pin the first selection. New arrivals or status changes must not displace a draft.
  useEffect(() => {
    if (card && selection[key] !== identity(card)) {
      setSelection((old) => ({ ...old, [key]: identity(card) }));
    }
  }, [key, card, selection]);

  // Do not persist attachments, secrets or unfinished replies. Keep a stable draft
  // through the temporary empty requests array emitted at recovery's run-start.
  useEffect(() => {
    const live = (id: string, actual: boolean) => {
      const [path, cid, request] = id.split('\0');
      const ws = sessions[path];
      if (!ws) return false;
      if (ws.conversationId !== cid) return true;
      if (ws.requests?.some((c) => (actual ? c.id : identity(c)) === request)) return true;
      return !actual && ws.activity !== 'idle' && recovering.current.has(id);
    };
    const clean = <T>(old: Record<string, T>, actual: boolean) => {
      const expired = Object.keys(old).filter((id) => !live(id, actual));
      if (!expired.length) return old;
      const next = { ...old };
      for (const id of expired) delete next[id];
      return next;
    };
    for (const id of recovering.current) {
      const [path, cid, request] = id.split('\0');
      const ws = sessions[path];
      if (
        !ws ||
        ws.conversationId !== cid ||
        ws.activity === 'idle' ||
        ws.requests?.some((c) => identity(c) === request && c.phase !== 'interrupted')
      )
        recovering.current.delete(id);
    }
    setDrafts((old) => clean(old, false));
    setErrors((old) => clean(old, true));
  }, [sessions]);

  function edit(patch: Partial<Draft>) {
    setDrafts((old) => ({ ...old, [draftId]: { ...(old[draftId] ?? blank), ...patch } }));
  }
  const id = key + card?.id;
  const recoveryKey = key + 'recovery';
  const lock = card?.phase === 'interrupted' ? recoveryKey : id;
  const previewId = card?.phase === 'interrupted' && card.planning && client.helpRecipient ? card.id : undefined;
  const [preview, setPreview] = useState<{ key: string; value?: HelpRecipient; failed?: boolean }>();
  const [attempt, retry] = useState(0);
  const previewKey = id + '\0' + attempt;
  useEffect(() => {
    if (!previewId || !client.helpRecipient) {
      setPreview(undefined);
      return;
    }
    let stale = false;
    void client.helpRecipient(active.path, active.conversationId, previewId).then(
      (value) => {
        if (!stale) setPreview({ key: previewKey, value });
      },
      () => {
        if (!stale) setPreview({ key: previewKey, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [client, active.path, active.conversationId, previewId, previewKey]);
  const recipient = previewId && preview?.key === previewKey ? preview.value : undefined;
  async function send(action: Action) {
    if (!card || locks.current.has(lock)) return;
    if (action === 'resume' && previewId && !recipient?.candidate) return;
    locks.current.add(lock);
    if (action === 'resume') {
      for (const target of cards) {
        if (target.id === card.id || card.recovery?.requestIds.includes(target.id))
          recovering.current.add(key + identity(target));
      }
    }
    setPending((old) => ({ ...old, [lock]: action }));
    setErrors((old) => ({ ...old, [id]: '' }));
    try {
      const editable = ['choice', 'input', 'manual'].includes(card.query.kind);
      const { text, selection, file } = draft;
      // Only the current host ID can be submitted, even after a stable-ID restore.
      const response = { id: card.id, action, ...(action === 'answer' && editable ? { text, selection, file } : {}) };
      await client.respond(
        active.path,
        active.conversationId,
        response as HelpResponse,
        action === 'resume' ? recipient?.confirmation : undefined,
      );
    } catch (error) {
      if (action === 'resume' && previewId) retry((n) => n + 1);
      const message = (error instanceof Error ? error.message : String(error)).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        '',
      );
      setErrors((old) => ({ ...old, [id]: message }));
    } finally {
      locks.current.delete(lock);
      setPending((old) => {
        const next = { ...old };
        delete next[lock];
        return next;
      });
    }
  }
  return {
    cards,
    card,
    recipient,
    recipientPending: !!previewId && preview?.key !== previewKey,
    recipientFailed: !!previewId && preview?.key === previewKey && !!preview.failed,
    checkRecipient: () => retry((n) => n + 1),
    draft,
    edit,
    send,
    pending: pending[lock],
    error: errors[id],
    focus: focus?.key === key && focus.id === card?.id ? focus : undefined,
    select,
    choose: (target: Card) => select(active, target),
    hasDraft: (c: Card) => hasDraft(drafts[key + identity(c)] ?? blank),
    dirty: Object.values(drafts).some(hasDraft),
  };
}
export type Assistance = ReturnType<typeof useAssistance>;
