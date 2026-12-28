import type { WorkspaceState, WorkspaceUpdate, OpenProjectResult } from './types.js';
import type { ProgressUpdate } from './desktop.js';

type Messages = WorkspaceState['messages'];
export type KnownWorkspace = Pick<WorkspaceState, 'revision' | 'conversationId'> & { projectKey: string };
export type ReopenedProject = Omit<OpenProjectResult, 'workspace'> & { workspace?: WorkspaceState };
export type TranscriptChange = Omit<WorkspaceUpdate, 'state'> & {
  state: ProgressUpdate;
  previous: number;
  count: number;
  keep: number;
  anchor: string;
  tail: Messages;
};
export type TranscriptPacket =
  | { kind: 'workspace'; value: WorkspaceUpdate }
  | { kind: 'progress'; value: ProgressUpdate }
  | { kind: 'transcript'; value: TranscriptChange };

export function sameSnapshot(stamp: KnownWorkspace | undefined, key: string, state: WorkspaceState) {
  return (
    stamp !== undefined &&
    stamp.projectKey === key &&
    state.revision === stamp.revision &&
    state.conversationId === stamp.conversationId
  );
}

// Per window. Only immutable message references are eligible for elision. A
// navigation, gap, different conversation or collected weak ref costs one
// full snapshot. The cache never keeps an old discussion alive.
export class TranscriptRelay {
  private previous = new Map<string, { cid: string; revision: number; messages: WeakRef<Messages> }>();
  clear() {
    this.previous.clear();
  }
  next(update: WorkspaceUpdate): TranscriptPacket {
    const { state, ...meta } = update;
    const { messages, ...progress } = state;
    const ref = this.previous.get(state.path);
    this.previous.delete(state.path);
    if (this.previous.size >= 64) this.previous.delete(this.previous.keys().next().value!);
    this.previous.set(state.path, {
      cid: state.conversationId,
      revision: state.revision,
      messages: new WeakRef(messages),
    });
    if (ref?.cid === state.conversationId && ref.revision + 1 === state.revision) {
      const old = ref.messages.deref();
      if (old === messages && update.reason === 'change') return { kind: 'progress', value: progress };
      if (old && old.length >= 240 && messages.length >= 240) {
        let keep = 0;
        const end = Math.min(messages.length, old.length);
        while (keep < end && old[keep] === messages[keep]) keep++;
        if (keep >= 240 && messages.length - keep <= 120) {
          return {
            kind: 'transcript',
            value: {
              ...meta,
              state: progress,
              previous: ref.revision,
              count: old.length,
              keep,
              anchor: messages[keep - 1]!.id,
              tail: messages.slice(keep),
            },
          };
        }
      }
    }
    return { kind: 'workspace', value: update };
  }
}

export function restoreChange(
  known: WorkspaceState | undefined,
  change: TranscriptChange,
): WorkspaceUpdate | undefined {
  const { state, previous, count, keep, anchor, tail, ...meta } = change;
  if (
    !known ||
    state.path !== known.path ||
    state.conversationId !== known.conversationId ||
    state.revision !== previous + 1 ||
    known.revision !== previous ||
    known.messages.length !== count ||
    !Number.isSafeInteger(keep) ||
    keep <= 0 ||
    count < keep ||
    known.messages[keep - 1]?.id !== anchor
  )
    return;
  const messages = keep === count && !tail.length ? known.messages : known.messages.slice(0, keep).concat(tail);
  return { ...meta, state: { ...state, messages } };
}
