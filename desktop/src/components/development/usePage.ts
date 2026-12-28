import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../../i18n';
import type { HubClient } from '../../shared/client';
import type { DebugAction, DebugCommand, DebugState } from '../../shared/development';
import type { CodeLocation } from '../../shared/editor';
import type { PreviewBounds } from '../../shared/previews';
import { detail, type FileBook } from '../code/book';
import type { Running } from './launch';

export type Point = { path: string; line: number };
export type DebugInfo = { points: Point[]; state?: DebugState; toggle: (at: Point) => void; active: boolean };
const rect = (el: HTMLElement): PreviewBounds => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.max(1, Math.floor(width)),
    height: Math.max(1, Math.floor(height)),
  };
};
function covered(el: HTMLElement) {
  if (
    document.hidden ||
    !el.clientWidth ||
    !el.clientHeight ||
    document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')
  )
    return true;
  const { x, y, width, height } = el.getBoundingClientRect();
  return !el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
}

export function usePage(args: {
  client: HubClient;
  book: FileBook;
  run?: Running;
  visible: boolean;
  points: Point[];
  onPause: (location?: CodeLocation) => void;
  onStop: () => void;
}) {
  const { client, book, run, visible, points } = args;
  const mount = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState('');
  const [state, setState] = useState<DebugState>();
  const [exceptions, setExceptions] = useState(false);
  const [error, fail] = useState('');
  const [reload, refresh] = useState(0);
  const [sending, setSending] = useState(false);
  const latest = useRef(args);
  const placeNow = useRef<(() => void) | undefined>(undefined);
  const owner = useRef('');
  const control = useRef(false);
  const wakeRead = useRef<(()=>void)|undefined>(undefined);
  const seq = useRef(0);
  const [saved, changed] = useState(book.saveCount);
  const observed = useRef(book.saveCount);
  const source = book.source;
  useLayoutEffect(() => {
    latest.current = args;
  });
  useLayoutEffect(() => {
    placeNow.current?.();
    if(visible)wakeRead.current?.();
  }, [visible]);
  useEffect(() => {
    const count = book.saveCount;
    if (observed.current === count) return;
    observed.current = count;
    if (!run || run.target.runtime || !book.lastSaved) return;
    // Saving HTML/CSS/JS refreshes the immutable static snapshot. Vite and
    // Next own their HMR and must never be reloaded by an editor save.
    if (!/\.(?:html?|css|[cm]?js|svg)$/i.test(book.lastSaved)) return;
    const timer = setTimeout(() => changed(count), 230);
    return () => clearTimeout(timer);
  }, [book.saveCount, run]);
  useLayoutEffect(() => {
    const el = mount.current;
    setToken('');
    setState(undefined);
    fail('');
    setSending(false);
    control.current = false;
    if (!run || !el) return;
    const id = crypto.randomUUID();
    owner.current = id;
    let attached = false,
      closed = false,
      issued = false,
      seen = '',
      lastShown: boolean | undefined;
    const close = () => {
      void client.closePage?.(id).catch(() => {});
    };
    const exit = (key: string, problem: string) => {
      if (key !== id || closed) return;
      closed = true;
      attached = false;
      owner.current = '';
      setState(undefined);
      setToken('');
      close();
      if (problem) fail(problem);
      else latest.current.onStop();
    };
    const off = client.onPageExit?.(exit);
    const place = () => {
      if (closed) return;
      const shown = latest.current.visible && !covered(el);
      const box = rect(el);
      if (!issued && shown) {
        issued = true;
        void (async () => {
          try {
            if (run.id) await client.showRuntime!(run.id, id, box);
            else
              await client.openPage!({
                dir: source.dir,
                name: run.target.entry,
                interactive: run.debug,
                token: id,
                bounds: box,
              });
            if (closed) return close();
            attached = true;
            place();
            if (run.debug) {
              const status = await client.debugPage!(source, id, { type: 'attach', exceptions });
              if (closed) return close();
              if (!status) throw Error(tr('当前页面无法启用调试。'));
              setState(status);
            }
            setToken(id);
          } catch (e) {
            if (!closed) exit(id, detail(e));
          }
        })();
        return;
      }
      if (!attached) return;
      if (shown && JSON.stringify(box) !== seen) {
        seen = JSON.stringify(box);
        void client.resizePage?.(id, box).catch((e) => exit(id, detail(e)));
      }
      if (shown !== lastShown) {
        lastShown = shown;
        void client.previewVisible?.(id, shown).catch((e) => exit(id, detail(e)));
      }
    };
    placeNow.current = place;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const modal = new MutationObserver((changes) => {
      if (
        changes.some((change) =>
          [...change.addedNodes, ...change.removedNodes].some(
            (n) =>
              n instanceof HTMLElement &&
              (n.matches('dialog,[role=dialog]') || n.querySelector('dialog,[role=dialog]')),
          ),
        )
      )
        place();
    });
    modal.observe(document.body, { childList: true, subtree: true });
    const reposition=(e:Event)=>{
      if(e.target===document || (e.target instanceof Element && e.target.contains(el)))place();
    };
    document.addEventListener('scroll',reposition,true);
    const timer = setInterval(()=>{ if(latest.current.visible && !document.hidden)place(); }, 1200);
    document.addEventListener('visibilitychange', place);
    window.addEventListener('resize', place);
    queueMicrotask(place);
    return () => {
      closed = true;
      owner.current = '';
      seq.current++;
      placeNow.current = undefined;
      observer.disconnect();
      modal.disconnect();
      document.removeEventListener('scroll',reposition,true);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', place);
      window.removeEventListener('resize', place);
      off?.();
      if (issued) close();
    };
  }, [run, client, source, reload, saved]);

  async function send(cmd: DebugCommand, id: string) {
    const current = ++seq.current;
    const info = await client.debugPage!(source, id, cmd);
    if (current !== seq.current || owner.current !== id) return;
    if (!info) throw Error(tr('调试连接已断开，请重新打开。'));
    setState((old) => (JSON.stringify(old) === JSON.stringify(info) ? old : info));
  }
  useEffect(() => {
    if (!token || !run?.debug) return;
    let dead = false;
    let timer: ReturnType<typeof setTimeout>;
    let configured = false;
    let reading=false, pending=false;
    const showing=()=>latest.current.visible && !document.hidden;
    const wake=()=>{
      if(dead || !showing())return;
      if(reading || control.current){pending=true;return;}
      clearTimeout(timer);
      timer=setTimeout(poll,16);
    };
    const poll = async () => {
      if (dead || token !== owner.current) return;
      reading=true;
      pending=false;
      try {
        if (!control.current) {
          if (!configured) {
            await send({ type: 'breakpoints', paths: points, exceptions }, token);
            configured = true;
          } else if (showing()) await send({ type: 'read' }, token);
        }
      } catch (e) {
        if (!dead) fail(detail(e));
        return;
      } finally { reading=false; }
      // The notification contains no debug data. Keep a slow wake-up for a
      // lost notification, and the former cadence on an older bridge.
      if (!dead && showing()) timer=setTimeout(poll,!configured || pending ? 32 : client.onDebugChanged?4000:380);
    };
    wakeRead.current=wake;
    const off=client.onDebugChanged?.(id=>{ if(id===token)wake(); });
    document.addEventListener('visibilitychange',wake);
    void poll();
    return () => {
      dead = true;
      wakeRead.current=undefined;
      off?.();
      document.removeEventListener('visibilitychange',wake);
      seq.current++;
      clearTimeout(timer);
    };
  }, [token, run, points, exceptions]);
  const pause = state?.paused;
  useEffect(() => {
    if (pause && visible) latest.current.onPause(pause.stack[0]?.at);
  }, [token, pause?.id, visible]);
  async function perform(action: DebugAction | 'clear' | 'reload') {
    if (!token || owner.current !== token || control.current) return;
    setSending(true);
    control.current = true;
    try {
      await send(
        action === 'clear' || action === 'reload' ? { type: action } : { type: 'control', action, pauseId: pause?.id },
        token,
      );
    } catch (e) {
      if (owner.current === token) fail(detail(e));
    } finally {
      if (owner.current === token) {
        control.current = false;
        setSending(false);
        wakeRead.current?.();
      }
    }
  }
  return {
    mount,
    state,
    exceptions,
    setExceptions,
    ready: !!token,
    perform,
    error,
    sending,
    refresh: () => (run?.debug && token && !error ? perform('reload') : refresh((n) => n + 1)),
  };
}
