// Serialized into the same isolated-world call as the existing checks. The
// only exemption is a non-rendered native dialog's single data-free close
// button. Never open the dialog, submit a form or return an element to Node.
function closedHelpOnly() {
  const forms = document.querySelectorAll('form');
  if (forms.length !== 1 || document.querySelector('[form],[formaction],[formmethod]')) return false;
  const form = forms[0];
  const host = form.closest('dialog');
  if (!(host instanceof HTMLDialogElement) || host.open || host.matches('[open],:modal') ||
    host.querySelector('a, dialog, input, select, textarea, [contenteditable], [role=button], [popover]') ||
    host.querySelectorAll('button').length !== 1 ||
    getComputedStyle(host).display !== 'none' || host.getClientRects().length) return false;
  if (form.getAttribute('method') !== 'dialog' || form.attributes.length !== 1 ||
    form.children.length !== 1 || form.getClientRects().length) return false;
  const close = form.firstElementChild;
  if (!(close instanceof HTMLButtonElement) || close.form !== form || close.type !== 'submit' ||
    close.getClientRects().length || close === document.activeElement || !/^(?:关闭|close)$/i.test(close.ariaLabel ?? '') ||
    Array.from(close.attributes).some(a => !['aria-label', 'autofocus', 'class', 'type'].includes(a.name))) return false;
  const marks = close.querySelectorAll('*');
  if (marks.length > 8 || !/^(?:[x×✕✖]|关闭|close)?$/i.test(form.textContent?.trim() ?? '')) return false;
  for (const mark of marks) {
    if (!(mark instanceof SVGElement) || !['svg', 'use', 'path'].includes(mark.localName)) return false;
    for (const a of mark.attributes) {
      if (mark.localName === 'use' && a.name === 'href' && /^#[A-Za-z][\w-]{0,63}$/.test(a.value)) continue;
      if (!['class', 'viewBox', 'aria-hidden', 'd', 'width', 'height'].includes(a.name)) return false;
    }
  }
  return true;
}

// Bind an application-owned reader to the contemporaneous DOM check. Both
// functions run in the same isolated world, synchronously on every read.
export function guardedReader(reader: (closedHelp: boolean) => unknown): string {
  return '(' + reader.toString() + ').bind(null,(' + closedHelpOnly.toString() + ')())';
}
