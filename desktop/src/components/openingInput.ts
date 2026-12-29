// The startup composer can be replaced while the user is still editing.
// Keep this bridge local to one app. A selection survives only the same
// render commit, and only for the same project, conversation and text.
export function createOpeningInput() {
  let composing: { done: Promise<void>; finish: () => void } | undefined;
  let compositionEnd: ReturnType<typeof setTimeout> | undefined;
  let transfer: ((key: string, cid: string, target: HTMLTextAreaElement) => void) | undefined;
  function finish() {
    clearTimeout(compositionEnd);
    composing?.finish();
    composing = undefined;
  }
  return {
    get pending() { return composing?.done; },
    begin() {
      clearTimeout(compositionEnd);
      if (composing) return;
      let resolve!: () => void;
      const done = new Promise<void>(complete => { resolve = complete; });
      composing = { done, finish: resolve };
    },
    end() {
      // Chromium can deliver the committed input just after compositionend.
      clearTimeout(compositionEnd);
      if (composing) compositionEnd = setTimeout(finish, 0);
    },
    leave(key: string, cid: string, source: HTMLTextAreaElement) {
      finish();
      if (!document.hasFocus() || document.activeElement !== source) return;
      const { selectionStart, selectionEnd, selectionDirection, value } = source;
      transfer = (project, conversation, target) => {
        if (key !== project || cid !== conversation || value !== target.value ||
            !document.hasFocus() || document.activeElement !== document.body ||
            target.closest('[inert]') || !target.getClientRects().length) return;
        target.focus({ preventScroll: true });
        target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      };
      queueMicrotask(() => { transfer = undefined; });
    },
    enter(key: string | undefined, cid: string, target: HTMLTextAreaElement | null) {
      const apply = transfer;
      transfer = undefined;
      if (key && target) apply?.(key, cid, target);
    },
  };
}

export type OpeningInput = ReturnType<typeof createOpeningInput>;
