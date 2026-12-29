import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { GlobalSearch } from '../../shared/workspaceSearch';
import type { HubConfig } from '../../shared/types';
import type { ConversationControls } from '../ConversationBar';
import type { WorkRound, WorkSession } from '../../shared/workSessions';

export type WorkbenchTarget = {
  dir:string;
  kind:'lead'|'work'|'consult';
  id:string;
  runId?:string;
  candidateId?:string;
  head?:string;
  live?:boolean;
  /** Display only. Draft delivery still requires the live receiver and exact ID. */
  recipient?:string;
  activityAt?:number;
  group?:boolean;
  combinationKey?:string;
  tab?:'changes'|'checks'|'preview';
};

type Props = {
  children:ReactNode;
  globalSearch?:GlobalSearch;
  editor?:import('../code/useFilePanel').FileControls;
  onStudioTask?:(target:{dir:string} & import('../pixel/teamDesks').StudioDestination)=>void;
  config?:HubConfig;
  leadReady?:boolean;
  dir?:string;
  onInspect?:(target:WorkbenchTarget)=>void;
  inspectOpen?:boolean;
  onTargetChange?:(target:WorkbenchTarget|null)=>void;
};
export type QuickItem={key:string;title:string;kind:WorkbenchTarget['kind'];member:string;status:string;unread:boolean;live:boolean;favorite:boolean};
type SessionSummary = { total:number; unread:number; hasPrevious:boolean };
type Command = 'search'|'new'|'history'|'last'|'jump';
type Context = Omit<Props,'children'> & {
  target:WorkbenchTarget|null;
  select:(target:WorkbenchTarget|null)=>void;
  head:HTMLDivElement|null;
  setHead:(node:HTMLDivElement|null)=>void;
  picker:HTMLDivElement|null;
  setPicker:(node:HTMLDivElement|null)=>void;
  lead:{current:ConversationControls|null};
  request:(type:Command,key?:string)=>void;
  command:{type:Command;dir?:string;key?:string}|null;
  quick:QuickItem[];
  summary?:SessionSummary;
  cache:(rows:QuickItem[],summary:SessionSummary)=>void;
  consume:()=>void;
};

const Workbench=createContext<Context|null>(null);
export const useWorkbench=()=>useContext(Workbench);
export const PageContext=createContext<WorkbenchTarget['kind']|null>(null);

export function WorkbenchProvider({children,dir,editor,globalSearch,onStudioTask,config,leadReady,onInspect,inspectOpen,onTargetChange}:Props) {
  const [target,select]=useState<WorkbenchTarget|null>(null);
  const [head,setHead]=useState<HTMLDivElement|null>(null);
  const [picker,setPicker]=useState<HTMLDivElement|null>(null);
  const lead=useRef<ConversationControls|null>(null);
  const [command,send]=useState<Context['command']>(null);
  const [list,save]=useState<{dir?:string;items:QuickItem[];summary:SessionSummary}>();
  const cache=useCallback((items:QuickItem[],summary:SessionSummary)=>save({dir,items,summary}),[dir]);
  const sessions=list?.dir===dir ? list : undefined;
  const request=useCallback((type:Command,key?:string)=>send({type,dir,key}),[dir]);
  const consume=useCallback(()=>send(null),[]);
  const current=target && target.dir===dir ? target : null;
  const latest=useRef(onTargetChange);
  useLayoutEffect(()=>{latest.current=onTargetChange;});
  useLayoutEffect(()=>{latest.current?.(current);},[current]);
  useLayoutEffect(()=>{send(null);save(undefined);},[dir]);
  return <Workbench.Provider value={{dir,editor,globalSearch,onStudioTask,config,leadReady,target:current,select,head,setHead,picker,setPicker,lead,onInspect,
    inspectOpen,command,request,consume,quick:sessions?.items ?? [],summary:sessions?.summary,cache}}>{children}</Workbench.Provider>;
}

// Report identity changes only, not each log update or composer keystroke.
export function useWorkbenchTarget(target?:WorkbenchTarget) {
  const select=useWorkbench()?.select;
  const key=JSON.stringify(target);
  useLayoutEffect(()=>{
    if (!select || !target) return;
    select(target);
    return ()=>select(null);
  },[select,key]);
}

export function workTarget(dir:string,s:WorkSession,r?:WorkRound):WorkbenchTarget {
  return {dir,kind:'work',id:s.id,runId:r?.id,head:r?.head,candidateId:s.candidateId};
}

export function TitleSlot({children}:{children:ReactNode}) {
  const host=useWorkbench();
  if (!host) return <>{children}</>;
  return host.head ? createPortal(children,host.head) : null;
}
