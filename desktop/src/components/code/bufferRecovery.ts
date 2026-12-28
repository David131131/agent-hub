import type { RecoveryDraft, RecoverySource, PerformanceClient, RecoveryResult } from '../../shared/scale.js';
import type { BufferTab } from './book.js';
import { workspacePreferences } from '../../workspaceMode.js';

type Slot = { id: string; timer?: ReturnType<typeof setTimeout>; since?: number; serial: number };
type Issue = Extract<RecoveryResult, { ok: false }>['reason'];

// Keep at most one scheduled write per tab. Changing a tab, hiding the panel
// or pausing an Agent never changes the project to which the backup belongs.
export class BufferRecovery {
  private entries = new Map<BufferTab, Slot>();
  private errors = new Map<BufferTab, Issue>();
  constructor(
    private source: RecoverySource,
    private invoke: NonNullable<PerformanceClient['editorRecovery']>,
    private redraw: () => void,
  ) {}
  active(id: string) {
    for (const entry of this.entries.values()) if (entry.id === id) return true;
    return false;
  }
  issue(tab: BufferTab) {
    return this.errors.get(tab);
  }
  private report(tab: BufferTab, reason?: Issue) {
    if (this.errors.get(tab) === reason) return;
    if (reason) this.errors.set(tab, reason);
    else this.errors.delete(tab);
    this.redraw();
  }
  sync(tabs: readonly BufferTab[]) {
    for (const t of tabs) this.changed(t);
  }
  changed(tab: BufferTab, restored?: RecoveryDraft) {
    if (tab.origin.candidate || tab.origin.live || tab.disk?.readOnly || tab.saving) return;
    const old = this.entries.get(tab);
    if (restored) this.entries.set(tab, { id: restored.id, serial: 0 });
    if (tab.disk && tab.disk.text === tab.text) {
      this.release(tab);
      return;
    }
    if (!workspacePreferences().recovery) {
      if (old) {
        clearTimeout(old.timer);
        old.timer = undefined;
        old.since = undefined;
        old.serial++;
      }
      this.report(tab);
      return;
    }
    if (!this.entries.has(tab)) this.entries.set(tab, { id: crypto.randomUUID(), serial: 0 });
    const slot = this.entries.get(tab)!;
    const request = ++slot.serial;
    clearTimeout(slot.timer);
    const now = Date.now();
    slot.since ??= now;
    const wait = restored ? 0 : Math.max(0, Math.min(750, slot.since + 4000 - now));
    slot.timer = setTimeout(() => {
      slot.timer = undefined;
      slot.since = undefined;
      if (this.entries.get(tab) !== slot || slot.serial !== request || !workspacePreferences().recovery) return;
      const show = (reason?: Issue) => {
        if (this.entries.get(tab) === slot && slot.serial === request) this.report(tab, reason);
      };
      if (tab.text.length > 512 * 1024) return show('limit');
      void this.invoke({
        type: 'put',
        source: this.source,
        id: slot.id,
        path: tab.path,
        text: tab.text,
        revision: tab.recoveryBase !== undefined ? tab.recoveryBase : (tab.disk?.revision ?? null),
      })
        .then((result) => show(result.ok ? undefined : result.reason))
        .catch(() => show('io'));
    }, wait);
  }
  release(tab: BufferTab) {
    const entry = this.entries.get(tab);
    if (!entry) return;
    this.entries.delete(tab);
    this.errors.delete(tab);
    clearTimeout(entry.timer);
    void this.invoke({ type: 'forget', source: this.source, id: entry.id }).catch(() => {});
  }
}
