import { useEffect } from 'react';

// The work and discussion channels share a wake policy, not a clock. A local
// timer repaint never fetches sessions. A wake can overtake a pre-sleep read.
export function watchSessions(
  dir: string,
  listen: (notify: (path: string) => void) => () => void,
  read: () => Promise<void>,
) {
  let live = true;
  let timer: number | undefined;
  let dirty = false;
  let wakeTimer: number | undefined;

  function sync(trailing = false) {
    if (!live) return;
    if (timer !== undefined) { dirty = true; return; }
    dirty = false;
    // Preserve the existing response time for isolated state transitions,
    // but limit sustained event streams to four follow-up reads per second.
    timer = window.setTimeout(() => {
      timer = undefined;
      if (dirty) sync(true);
    }, trailing ? 250 : 64);
    void read();
  }
  const wake = () => {
    if (!live || wakeTimer !== undefined) return;
    wakeTimer = window.setTimeout(() => { wakeTimer = undefined; }, 250);
    window.clearTimeout(timer);
    timer = undefined;
    sync();
  };
  const visibility = () => {
    if (!document.hidden) return wake();
    window.clearTimeout(wakeTimer);
    wakeTimer = undefined;
  };
  const unsubscribe = listen(path => { if (path === dir) sync(); });
  window.addEventListener('focus', wake);
  window.addEventListener('pageshow', wake);
  document.addEventListener('resume', wake);
  document.addEventListener('visibilitychange', visibility);
  void read();
  return () => {
    live = false;
    window.clearTimeout(timer);
    window.clearTimeout(wakeTimer);
    unsubscribe();
    window.removeEventListener('focus', wake);
    window.removeEventListener('pageshow', wake);
    document.removeEventListener('resume', wake);
    document.removeEventListener('visibilitychange', visibility);
  };
}

// Reconcile a missed final event only for active work. A fresh snapshot resets
// the interval. Ordinary sessions have no polling, even with many open tabs.
export function useActiveRefresh(snapshot: unknown, read: () => Promise<void>) {
  useEffect(() => {
    if (!snapshot) return;
    const timer = window.setInterval(read, 30_000);
    return () => window.clearInterval(timer);
  }, [snapshot, read]);
}
