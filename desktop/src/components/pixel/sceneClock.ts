import { useEffect, useState, type RefObject } from 'react';
import { watchMode, workspaceMode } from '../../workspaceMode.js';

// One clock for the whole visible scene. The idle motion is two physical
// pixel steps every 1.3s, so it needs neither per-image timers nor 60fps
// compositor animations for dozens of earlier messages.
type Participant = { visible: boolean; idle: boolean; onShow?: (visible: boolean, motion: boolean) => void };
const scene = new Map<HTMLElement, Participant>();
const idle = new Set<HTMLElement>();
let observer: IntersectionObserver | undefined;
let media: MediaQueryList | undefined;
let stop: (() => void) | undefined;
let timer: number | undefined;
let frame = 0;
const steps = ['0', '1', '2', '1'];

function animate() {
  if (!idle.size || workspaceMode() === 'economy') {
    window.clearInterval(timer);
    timer = undefined;
    return;
  }
  if (timer !== undefined) return;
  timer = window.setInterval(() => {
    const y = steps[++frame % steps.length]!;
    for (const el of idle) el.dataset.bob = y;
  }, 650);
}
function sync(el: HTMLElement, item: Participant) {
  const live = item.visible && !document.hidden;
  el.toggleAttribute('data-offscreen', !live);
  // A visible task must keep updating even when decorative frames are off.
  const motion = live && !media?.matches;
  item.onShow?.(live, motion);
  if (item.idle && motion && workspaceMode() === 'auto') {
    idle.add(el);
    el.dataset.bob = steps[frame % steps.length]!;
  } else {
    idle.delete(el);
    delete el.dataset.bob;
  }
}
function refresh() {
  for (const [el, item] of scene) sync(el, item);
  animate();
}
export function observeScene(el: HTMLElement, idlePose: boolean, onShow?: Participant['onShow']) {
  if (!scene.size) {
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (rows) => {
          for (const row of rows) {
            const target = row.target as HTMLElement;
            const item = scene.get(target);
            if (!item) continue;
            item.visible = row.isIntersecting && row.intersectionRatio > 0;
            sync(target, item);
          }
          animate();
        },
        { threshold: [0, 0.01] },
      );
    }
    media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    media?.addEventListener?.('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    stop = watchMode(refresh);
  }
  const entry = { visible: !observer, idle: idlePose, onShow };
  scene.set(el, entry);
  sync(el, entry);
  observer?.observe(el);
  animate();
  return () => {
    observer?.unobserve(el);
    idle.delete(el);
    scene.delete(el);
    delete el.dataset.bob;
    el.removeAttribute('data-offscreen');
    if (!scene.size) {
      observer?.disconnect();
      observer = undefined;
      media?.removeEventListener?.('change', refresh);
      media = undefined;
      document.removeEventListener('visibilitychange', refresh);
      stop?.();
      stop = undefined;
    }
    animate();
  };
}

export function useVisibleScene(el: RefObject<HTMLElement | null>) {
  const [visible, show] = useState(false);
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    if (el.current) return observeScene(el.current, false, (live, animate) => {
      show(live);
      setMotion(animate);
    });
  }, [el]);
  return { visible, motion };
}
