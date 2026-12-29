import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { debugLines, markerExtension, type LineMarkers } from './debugLines';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { gotoLine, closeSearchPanel, openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { MergeView } from '@codemirror/merge';
import type { Comparison } from './compare';
import { language, tr } from '../../i18n';
import { type BufferTab, type FileBook, locked } from './book';
import { bindings, codeExtensions, decorations, loadSyntax } from './surface';

export type Cursor = { line:number; column:number; length:number; label?:string };
export type Selected = Cursor & { text:string; fromLine:number; toLine:number; side?:'left'|'right' };
export interface SurfaceHandle {
  jump(line:number,column?:number,length?:number):void;
  word():string;
  goToLine():void;
  find(): void;
  selected(): Selected | undefined;
  focus(): void;
}
function coordinates(state: EditorState): Cursor {
  const {head,from,to} = state.selection.main;
  const line = state.doc.lineAt(head);
  return {line:line.number, column:head-line.from+1, length:to-from};
}
function selected(view: EditorView, label?: string): Selected {
  const state = view.state;
  const { from,to } = state.selection.main;
  return {
    ...coordinates(state), text:to-from <= 4000 ? state.sliceDoc(from,to) : '',
    fromLine:state.doc.lineAt(from).number, toLine:state.doc.lineAt(Math.max(from,to-1)).number, label,
  };
}

// A tab owns its immutable EditorState (history, selection, folds). Only the
// selected view has a DOM, listeners and parser work. Session changes never
// recreate the view or transfer an edit to a different text buffer.
export function CodeSurface({tab,book,split,onCursor,handle,markers,active=true}:{
  tab:BufferTab;
  book:FileBook;
  split?:Comparison;
  onCursor:(cursor:Cursor)=>void;
  handle:Ref<SurfaceHandle>;
  markers?:LineMarkers;
  active?:boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const focus = useRef<{view:EditorView; label?:string; side?:Selected['side']} | undefined>(undefined);
  const locale = language();
  const primary = useRef(active);
  const activeMarkers = useRef(markers);
  useLayoutEffect(()=>{
    primary.current=active;
    if(active && focus.current)onCursor({...coordinates(focus.current.view.state),label:focus.current.label});
  },[active,onCursor]);
  useLayoutEffect(()=>{activeMarkers.current=markers;});
  useImperativeHandle(handle, () => ({
    jump(number,column=1,length=0) {
      const view=focus.current?.view;
      if(!view)return;
      const line=view.state.doc.line(Math.max(1,Math.min(view.state.doc.lines,number)));
      const from=Math.min(line.to,line.from+Math.max(0,column-1));
      view.dispatch({selection:{anchor:from,head:Math.min(line.to,from+length)},
        effects:EditorView.scrollIntoView(from,{y:'center',x:'nearest'})});
      view.focus();
    },
    word(){
      const state=focus.current?.view.state;
      if(!state)return '';
      const sel=state.selection.main;
      const found=sel.empty?state.wordAt(sel.head):sel;
      return found && found.to-found.from<=160?state.sliceDoc(found.from,found.to):'';
    },
    goToLine(){if(focus.current)gotoLine(focus.current.view);},
    find() { if (focus.current) openSearchPanel(focus.current.view); },
    selected() { return focus.current && {...selected(focus.current.view, focus.current.label), side:focus.current.side}; },
    focus() { focus.current?.view.focus(); },
  }),[]);
  useLayoutEffect(() => {
    const node = host.current!;
    const label = (view: EditorView) => split && (view === merge?.b ? split.right.label : split.left.label);
    let merge: MergeView | undefined;
    const move = (view: EditorView) => {
      focus.current = {view,label:label(view),side:split && (view === merge?.b ? 'right' : 'left')};
      if(primary.current)onCursor({...coordinates(view.state),label:label(view)});
    };
    const dynamic = decorations(locale === 'zh-CN',[debugLines.of([]),EditorView.updateListener.of(u => {
      if (u.docChanged && !split) book.edit(tab,u.state.doc.toString());
      if (u.docChanged || u.selectionSet || (u.focusChanged && u.view.hasFocus)) move(u.view);
    })]);
    const ext = (readOnly:boolean) => codeExtensions(tab.path,readOnly,!!split,dynamic);
    let views: EditorView[];
    if (split) {
      merge = new MergeView({
        parent:node, a:{doc:split.left.text,extensions:ext(true)}, b:{doc:split.right.text,extensions:ext(true)},
        highlightChanges:true,gutter:true,diffConfig:{scanLimit:500,timeout:100},
      });
      views = [merge.a,merge.b];
    } else {
      const stored = tab.memory;
      const state = stored?.state.update({effects:bindings.reconfigure(dynamic)}).state ??
        EditorState.create({ doc:tab.text, extensions:ext(locked(tab)) });
      const editor = new EditorView({state,parent:node});
      if (stored) {
        editor.scrollDOM.scrollTop = stored.top;
        editor.scrollDOM.scrollLeft = stored.left;
      }
      views = [editor];
    }
    move(views[0]);
    const release = loadSyntax(tab.path, views);
    // Escape from the built-in search panel must not hide the whole workspace.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const view = views.find(v => v.dom.contains(e.target as Node) && searchPanelOpen(v.state));
      if (!view) return;
      e.stopPropagation();
      e.preventDefault();
      closeSearchPanel(view);
      view.focus();
    };
    node.addEventListener('keydown',escape,true);
    return () => {
      node.removeEventListener('keydown',escape,true);
      release();
      focus.current = undefined;
      if (merge) merge.destroy();
      else {
        const editor = views[0];
        // Do not retain React callbacks, a detached view or an old recipient.
        tab.memory = { state:editor.state.update({effects:bindings.reconfigure([])}).state,
          top:editor.scrollDOM.scrollTop,left:editor.scrollDOM.scrollLeft };
        editor.destroy();
      }
    };
  },[book,tab,split,locale,onCursor]);
  const markerKey=markers?.enabled ? JSON.stringify([markers.points,markers.stopped,markers.hint]):'';
  useLayoutEffect(()=>{
    const view=focus.current?.view;
    if (!view || split)return;
    const config=activeMarkers.current;
    view.dispatch({effects:debugLines.reconfigure(markerExtension(config && {
      ...config,toggle:n=>activeMarkers.current?.toggle(n),
    }))});
  },[book,tab,split,markerKey,locale,onCursor]);
  return <div className="hub-code flex flex-col h-full min-w-0 min-h-0" data-code-path={tab.path}>
    {split && <div className="grid grid-cols-2 gap-px border-y border-line bg-line" data-compare="">
      {[split.left,split.right].map((side,i) => <span key={i} title={side.label}
        className="text-[11px] text-ink-secondary font-medium px-3 py-1.5 bg-canvas truncate">{side.label}</span>)}
    </div>}
    <div ref={host} className="hub-code-host min-h-0 min-w-0 flex-1" aria-label={tr("代码编辑区")} />
  </div>;
}
