import type { WebContents } from 'electron';
import { setTimeout as wait } from 'node:timers/promises';
import type { Check } from '../../../src/core/verification.js';

// Pointer interception, not a screenshot heuristic. All references stay in
// the isolated world and are compared by identity across two observations.
function playerHit() {
  const controls = Array.from(document.querySelectorAll('button'));
  if (controls.length > 120) return 'unknown';
  const targets = controls.filter(el =>
    /^(?:[▶▷]\s*)?(?:播放(?:音乐|音频)?|开始播放|play)$/i.test((el.ariaLabel || el.innerText).trim()) &&
    el.checkVisibility({ checkOpacity:true, checkVisibilityCSS:true }) && !el.closest('[aria-hidden=true],[inert]'));
  if (targets.length !== 1) return 'unknown';
  const button = targets[0];
  if (button.form || button.disabled || button.matches('[aria-disabled=true],[aria-labelledby]') ||
      (button.hasAttribute('type') && button.type !== 'button')) return 'unknown';
  const r = button.getBoundingClientRect();
  if (r.width < 16 || r.height < 16 || r.x < 0 || r.y < 0 || r.bottom > innerHeight || r.right > innerWidth)
    return 'unknown';
  const key = Symbol.for('hub.offline.hit');
  const box = globalThis as unknown as Record<symbol, {
    button: HTMLButtonElement; cover: Element; rect: string;
  }>;
  let cover: Element | undefined, intercepted = 0;
  for (const dx of [0.25, 0.5, 0.75]) for (const dy of [0.25, 0.5, 0.75]) {
    const stack = document.elementsFromPoint(r.x + dx * r.width, r.y + dy * r.height);
    const hit = stack[0];
    if (button.contains(hit)) continue;
    if (!hit || hit.contains(button) || !stack.some(el => button.contains(el)) ||
        (cover && cover !== hit) || getComputedStyle(hit).pointerEvents === 'none') return 'unclear';
    cover = hit;
    intercepted++;
  }
  if (!intercepted || !cover) return 'open';
  if (intercepted !== 9) return 'unclear';
  const rect = [r.x, r.y, r.width, r.height].join(',');
  const last = box[key];
  box[key] = { button, cover, rect };
  return last?.button === button && last.cover === cover && last.rect === rect ? 'stable' : 'blocked';
}

export async function intercepted(wc: WebContents, signal: AbortSignal): Promise<Check | undefined> {
  const read = (): Promise<ReturnType<typeof playerHit>> =>
    wc.executeJavaScriptInIsolatedWorld(17415, [{ code: '(' + playerHit.toString() + ')()' }]);
  const hit = await read();
  if (hit === 'open' || hit === 'unknown') return;
  await wait(180, undefined, { signal });
  const stable = hit === 'blocked' && await read() === 'stable';
  return {
    name: '页面验收 · 播放', state: 'skipped',
    detail: stable ? '播放按钮的 9 个采样点连续两次被同一元素遮挡，已跳过点击。' :
      '播放按钮的点击区域不明确，未确认持续遮挡，已跳过点击。',
  };
}
