import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleAlert, LockKeyhole, X } from 'lucide-react';
import { tr } from '../../i18n';
import type { EditorWorkspaceProps } from '../../shared/editor';
import { FileIcon, focus, IconButton } from './Controls';
import { leaf, nextTab, tabContext } from './model';

type Props = Pick<EditorWorkspaceProps,'tabs'|'activeId'|'onSelect'|'onCloseTab'> & {panel:string};

export function EditorTabs({tabs,activeId,onSelect,onCloseTab,panel}:Props) {
  const list = useRef<HTMLDivElement>(null);
  const [edges, set] = useState({left:false,right:false,overflow:false});
  const {overflow}=edges;
  function measure() {
    const el = list.current;
    if (!el) return;
    const overflow = el.scrollWidth - el.parentElement!.clientWidth > 1;
    const left = el.scrollLeft > 1;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
    set(s => s.left===left && s.right===right && s.overflow===overflow ? s : {left,right,overflow});
  }
  function reveal() {
    const el=list.current;
    const active=el?.querySelector('[aria-selected="true"]')?.parentElement;
    if (!el || !active) return;
    // Only move this strip, never the containing chat or editor.
    const strip=el.getBoundingClientRect();
    const item=active.getBoundingClientRect();
    if (item.left < strip.left) el.scrollLeft+=item.left-strip.left;
    else if (item.right > strip.right) el.scrollLeft+=item.right-strip.right;
  }
  useLayoutEffect(()=>{
    const el = list.current!;
    const observer = new ResizeObserver(()=>{reveal();measure();});
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    measure();
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{reveal();measure();},[activeId,tabs.length,overflow]);
  const shift = (direction:number) => list.current!.scrollBy({left:direction*list.current!.clientWidth*0.75});
  return <div className="flex min-w-0 shrink-0 items-center bg-canvas">
    {overflow && <IconButton label={tr("向左滚动标签")} disabled={!edges.left} onClick={()=>shift(-1)}><ChevronLeft size={14}/></IconButton>}
    <div ref={list} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]" onScroll={measure}
      onWheel={e=>{
        if (!overflow || e.deltaX || e.ctrlKey || !e.deltaY) return;
        e.currentTarget.scrollLeft += e.deltaY;
      }}>
      <div className="flex w-max gap-0.5" role="tablist" aria-label={tr("已打开的文件")}>
        {tabs.map((tab,i)=>{
          const current = activeId===tab.id;
          const dirty = tab.dirty || tab.unsavedNew;
          const detail = tabContext(tab,tabs);
          const title = [tab.path, tab.candidate, dirty && tr("未保存"), tab.conflict, tab.readOnly].filter(Boolean).join(' · ');
          return <div key={tab.id} role="presentation" className={'group flex items-center max-w-52 pr-1 '+
            (current?'bg-surface text-ink shadow-[inset_0_2px_var(--text-primary)]':'text-ink-secondary hover:bg-hover')}>
            <button type="button" role="tab" data-editor-tab={tab.id} title={title} aria-label={title}
              aria-controls={current ? panel : undefined} aria-selected={current}
              tabIndex={current || (!activeId && i===0) ? 0 : -1}
              className={'flex min-w-0 items-center gap-1.5 pl-2.5 pr-1.5 h-9 cursor-pointer '+focus}
              onClick={()=>onSelect(tab.id)}
              onKeyDown={e=>{
                if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
                const next=nextTab(e.key,i,tabs.length);
                if (e.key==='Delete' && !tab.saving && !e.repeat) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                } else if (next!==undefined) {
                  e.preventDefault();
                  list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus({preventScroll:true});
                  onSelect(tabs[next].id);
                }
              }}>
              <FileIcon path={tab.path}/>
              <span className="truncate font-medium">{leaf(tab.path)}</span>
              {detail && <span className="max-w-16 truncate text-[11px] text-ink-muted">{detail}</span>}
              {tab.conflict ? <CircleAlert size={13} className="shrink-0 text-warn"/> :
                (tab.candidate || tab.readOnly) && <LockKeyhole size={12} className="shrink-0"/>}
            </button>
            <IconButton label={tr("关闭标签 {0}",title)} className="relative size-5" tabIndex={current?0:-1}
              disabled={tab.saving} onClick={()=>onCloseTab(tab.id)}>
              {dirty && <span aria-hidden className="absolute size-1.5 rounded-full bg-activity group-hover:hidden group-focus-within:hidden"/>}
              <X size={13} className={(!current || dirty) ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : ''}/>
            </IconButton>
          </div>;
        })}
      </div>
    </div>
    {overflow && <IconButton label={tr("向右滚动标签")} disabled={!edges.right} onClick={()=>shift(1)}><ChevronRight size={14}/></IconButton>}
  </div>;
}
