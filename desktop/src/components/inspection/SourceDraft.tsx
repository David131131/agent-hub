import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { tr } from '../../i18n/index.js';
import { useWorkbench } from '../workbench';
import { sameSession, type Inspection } from './model';

type Receiver = Pick<Inspection,'dir'|'kind'|'id'> & {draft:string;limit:number;update:(text:string)=>void};
const Editor = createContext<{current:Receiver | null}|null>(null);

export function SourceDraftProvider({children}:{children:React.ReactNode}) {
  const active = useRef<Receiver|null>(null);
  return <Editor.Provider value={active}>{children}</Editor.Provider>;
}

// Only the visible editor may accept a reference. Its local edits take precedence
// over persisted drafts, even if autosave has not yet run.
export function SourceReceiver(props: Receiver) {
  const editor=useContext(Editor);
  useLayoutEffect(()=>{
    if(!editor)return;
    editor.current=props;
    return ()=>{if(editor.current===props)editor.current=null;};
  });
  return null;
}

export function useSourceQuote(target:Inspection, lead:(text:string)=>void, close:()=>void) {
  const shell=useWorkbench();
  const editor=useContext(Editor);
  const live=useRef(shell?.target);
  useLayoutEffect(()=>{
    live.current=shell?.target;
    return ()=>{live.current=null;};
  });
  return (text:string) => {
    const changed=()=>Error(tr("当前会话已变化，请重新选择。"));
    if(!live.current || !sameSession(target,live.current) || (target.kind==='work' &&
      (target.runId!==live.current.runId || target.candidateId!==live.current.candidateId || target.head!==live.current.head)))
      throw changed();
    if(target.kind==='lead')lead(text);
    else {
      const receiver=editor?.current;
      if(!receiver || !sameSession(target,receiver))throw changed();
      const next=[receiver.draft,text].filter(Boolean).join('\n\n');
      if(next.length>receiver.limit)throw Error(tr("草稿过长，请缩短选段后再试。"));
      receiver.update(next);
    }
    close();
  };
}
