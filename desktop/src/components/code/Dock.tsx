import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../../i18n';

const clamp = (value:number, size:number) => Math.round(Math.min(size - 400,Math.max(440,value)));
export function Dock({ expanded, children, onKey }:{
  expanded:boolean; children:ReactNode; onKey:(event:KeyboardEvent<HTMLElement>)=>void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [room,set] = useState(0);
  const [preferred,resize] = useState<number>();
  const cover = expanded || room < 875;
  const width = clamp(preferred ?? Math.min(810,room*0.575),room);
  useLayoutEffect(() => {
    const node = panel.current!.parentElement!;
    const changed = () => set(node.clientWidth);
    changed();
    const observer = new ResizeObserver(changed);
    observer.observe(node);
    return () => observer.disconnect();
  },[]);
  useLayoutEffect(() => {
    const main = panel.current!.parentElement?.querySelector('main');
    if (!main || !cover) return;
    const old = main.inert;
    const isolation = main.style.isolation;
    // Animated pixel desks use their own z-index. Keep the mounted chat
    // beneath the covering pane, including during a resize or a theme change.
    main.style.isolation = 'isolate';
    main.inert = true;
    return () => {main.inert = old;main.style.isolation = isolation;};
  },[cover]);
  return <aside ref={panel} data-editor-dock={cover?'full':'split'}
    className={'min-h-0 min-w-0 bg-surface border-l border-line '+(expanded?'fixed inset-x-0 bottom-0 top-11 z-30':cover?'absolute inset-0 z-10':'relative shrink-0 h-full')}
    style={cover ? undefined : {width}} onKeyDown={onKey}>
    {!cover && <div role="separator" tabIndex={0} aria-label={tr("调整编辑器宽度")} aria-orientation="vertical"
      aria-valuemin={440} aria-valuemax={room-400} aria-valuenow={width}
      className="absolute inset-y-0 -left-1 w-2 z-20 cursor-col-resize focus-visible:bg-activity-soft hover:bg-activity-soft touch-none"
      onDoubleClick={()=>resize(undefined)}
      onKeyDown={e=>{
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        resize(clamp(width + (e.key==='ArrowRight'?-32:32),room));
      }}
      onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        resize(clamp(panel.current!.getBoundingClientRect().right-e.clientX,room));
      }}/>}
    {children}
  </aside>;
}
