import type { WebContents } from 'electron';
import { setTimeout as wait } from 'node:timers/promises';
import type { BrowserProbe } from '../checks/contract.js';
import type { Check } from '../../../src/core/verification.js';
import { inspect, type List, type Scene } from './dom.js';
import { advanced, button, original, sameList, receipt, target, type Action, type Item } from './policy.js';

interface Environment {
  wc: WebContents;
  probe: BrowserProbe;
  signal: AbortSignal;
  allowed: () => boolean;
  activity: () => Promise<number>;
  reload: () => Promise<void>;
}

/** Construct only for an explicitly authorized, muted, local batch. */
export class Interactions {
  readonly results: Check[] = [];
  constructor(private readonly env: Environment) {}

  private pause(ms: number) {
    return wait(ms, undefined, { signal: this.env.signal });
  }

  private guard() {
    const { wc, probe, signal, allowed } = this.env;
    signal.throwIfAborted();
    probe.signal.throwIfAborted();
    if (wc.isDestroyed() || !wc.isAudioMuted() || wc.session.isPersistent() || !allowed()) throw Error();
  }

  private async read(adjust?: 'zero' | 'restore'): Promise<Scene | undefined> {
    this.guard();
    const code = '(' + inspect.toString() + ')(' + (adjust ? JSON.stringify(adjust) : '') + ')';
    return this.env.wc.executeJavaScriptInIsolatedWorld(17415, [{ code }]);
  }

  private async frame() {
    this.guard();
    const page = await this.env.probe.observe();
    if (page.sensitive || page.controls.some(c => c.sensitive !== false)) throw Error();
    const scene = await this.read();
    this.guard();
    if (!scene) throw Error();
    return { scene, page };
  }

  async ready() {
    try { await this.frame(); return true; } catch { this.env.signal.throwIfAborted(); return false; }
  }

  private async click(action: Action, test: (state: Scene) => boolean) {
    for (const type of ['hover', 'click'] as const) {
      const { scene, page } = await this.frame();
      const id = target(page, scene, action);
      if (!id || !test(scene)) throw Error();
      await this.env.probe.perform({ type, id });
    }
    await this.pause(110);
    return (await this.frame()).scene;
  }

  private async check(item: Item, run: () => Promise<boolean>) {
    let passed = false;
    try {
      passed = await run();
      this.guard();
    } catch {
      this.env.signal.throwIfAborted();
      passed = false;
    }
    this.results.push(receipt(item, passed));
  }

  // Measure signal activity only. No audio or waveform leaves the page.
  private async signal(level: 1 | 2) {
    for (let n = 0; n < 7; n++) {
      this.guard();
      if (await this.env.activity() === level) {
        await this.pause(100);
        if (await this.env.activity() === level) return true;
      }
      await this.pause(80);
    }
    return false;
  }

  // Called inside the original play/pause pair. Do not replay audio or
  // repeat an action just because a receipt was missing.
  async audio() {
    const start = (await this.frame()).scene;
    const volume = start.volume;
    if (volume === undefined || volume <= 0) return;
    await this.check('音量', async () => {
      if (!await this.signal(2)) return false;
      if ((await this.frame()).scene.volume !== volume) return false;
      await this.read('zero');
      await this.pause(150);
      const quiet = await this.signal(1);
      if ((await this.frame()).scene.volume !== 0) return false;
      await this.read('restore');
      await this.pause(110);
      const recovered = await this.signal(2);
      return quiet && recovered && (await this.frame()).scene.volume === volume;
    });
    if (button(start, 'mute')) await this.check('静音', async () => {
      if (!await this.signal(2)) return false;
      const changed = await this.click('mute', s => s.volume === volume);
      if (!button(changed, 'unmute')) return false;
      const quiet = await this.signal(1);
      const restored = await this.click('unmute', s => s.volume === changed.volume);
      return quiet && restored.volume === volume && !!button(restored, 'mute') && await this.signal(2);
    });
  }

  private async transport(list: List) {
    const moved = await this.click('next', s => !!s.list?.synced && original(list, s.list));
    if (!moved.list || !sameList(list, moved.list) ||
        moved.list.selected !== (list.selected + 1) % list.names.length) return false;
    const restored = await this.click('previous', s => sameList(list, s.list) && s.list?.selected === moved.list?.selected);
    return advanced(list, moved.list) && original(list, restored.list);
  }

  private async keyboard(level: number) {
    const press = async (key: 'ArrowDown' | 'ArrowUp', before: number) => {
      const { page, scene } = await this.frame();
      if (scene.volume !== before || page.controls.some(c => c.focused && c.role !== 'button')) throw Error();
      await this.env.probe.perform({ type: 'press', key });
      await this.pause(90);
      return (await this.frame()).scene;
    };
    const changed = await press('ArrowDown', level);
    if (changed.volume === undefined || changed.volume >= level || changed.volume < 1) return false;
    const restored = await press('ArrowUp', changed.volume);
    return restored.volume === level;
  }

  private async theme(from: 'light' | 'dark') {
    const to = from === 'dark' ? 'light' : 'dark';
    await this.click(to, s => s.theme === from);
    await this.pause(250);
    const changed = (await this.frame()).scene;
    if (!button(changed, from)) return false;
    await this.click(from, () => true);
    await this.pause(250);
    const restored = (await this.frame()).scene;
    return changed.theme === to && restored.theme === from && !!button(restored, to);
  }

  private async search(list: List) {
    const { scene, page } = await this.frame();
    const field = scene.search;
    const name = list.names[list.selected];
    if (!field || field.value || !original(list, scene.list) ||
        list.names.filter(n => n.toLowerCase().includes(name.toLowerCase())).length !== 1) return false;
    const ids = page.controls.filter(c => c.name === field.name);
    const input = ids[0];
    if (ids.length !== 1 || input.role !== 'searchbox' || input.type !== 'search' ||
        input.disabled || input.value || input.href) return false;
    // Only the current local track name is typed, never a credential,
    // application setting, real query, command or user-supplied string.
    await this.env.probe.perform({ type: 'fill', id: input.id, value: name });
    await this.pause(250);
    const narrowed = (await this.frame()).scene;
    if (narrowed.search?.value !== name || !sameList(list, narrowed.list)) return false;
    const matched = narrowed.list?.visible;
    const restored = await this.click('clear', s => s.search?.value === name && sameList(list, s.list));
    return !!matched && matched.length === 1 && matched[0] === name && restored.search?.value === '' && original(list, restored.list);
  }

  private async filter(list: List) {
    const filtered = await this.click('filter', s => original(list, s.list) &&
      button(s, 'filter')?.pressed === false && !!button(s, 'unfavorite'));
    const matched = filtered.list?.visible;
    const restored = await this.click('filter', s => sameList(list, s.list) && button(s, 'filter')?.pressed === true);
    return !!matched && matched.length === 1 && matched[0] === list.names[list.selected] &&
      original(list, restored.list) && button(restored, 'filter')?.pressed === false;
  }

  private async refresh() {
    this.guard();
    await this.env.reload();
    await this.pause(120);
    return (await this.frame()).scene;
  }

  private async favorite(list: List) {
    const added = await this.click('favorite', s => original(list, s.list));
    if (!original(list, added.list) || !button(added, 'unfavorite')) return false;
    if (button(added, 'filter')?.pressed === false) await this.check('筛选', () => this.filter(list));
    const loaded = await this.refresh();
    // Never unmark an existing favorite. Only the exact item just added
    // to this throw-away session can be toggled back, once.
    if (!original(list, loaded.list) || !button(loaded, 'unfavorite')) return false;
    const removed = await this.click('unfavorite', s => original(list, s.list));
    if (!original(list, removed.list) || !button(removed, 'favorite')) return false;
    const final = await this.refresh();
    return original(list, final.list) && !!button(final, 'favorite');
  }

  async finish(channelChecked: boolean) {
    try {
      const initial = (await this.frame()).scene;
      if (initial.volume !== undefined && initial.volume >= 10 &&
          initial.buttons.some(b => /^(?:播放|play)$/i.test(b.name)) &&
          !this.results.some(c => c.name === '页面验收 · 音量'))
        this.results.push(receipt('音量', false));
      const list = initial.list;
      if (list && button(initial, 'next') && button(initial, 'previous') && !(list.kind === '频道' && channelChecked))
        await this.check(list.kind, () => this.transport(list));
      const state = (await this.frame()).scene;
      if (state.volume !== undefined && state.volume >= 10 && button(state, 'previous'))
        await this.check('键盘', () => this.keyboard(state.volume!));
      if (state.theme && button(state, state.theme === 'dark' ? 'light' : 'dark'))
        await this.check('主题', () => this.theme(state.theme!));
      if (list?.kind === '曲目' && original(list, state.list)) {
        if (state.search?.value === '') await this.check('搜索', () => this.search(list));
        if (button(state, 'favorite')) await this.check('收藏', () => this.favorite(list));
      }
    } catch { this.env.signal.throwIfAborted(); }
  }
}
