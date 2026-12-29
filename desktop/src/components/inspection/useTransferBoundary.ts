import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';

// An IPC reply may arrive in the same batch as a recipient switch, a changed
// selection or a final keystroke. Wait for React to commit that batch before
// consulting the live receiver and the operation's cancellation token. No
// timers, background polling or retained source material are needed.
export function useTransferBoundary() {
  const [revision, advance] = useReducer((n:number)=>n+1,0);
  const active=useRef(false);
  const pending=useRef(new Set<()=>void>());
  const release=useCallback(()=>{
    for(const resume of pending.current) resume();
    pending.current.clear();
  },[]);
  useLayoutEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;release();};
  },[release]);
  useLayoutEffect(release,[revision,release]);
  return useCallback(()=>new Promise<void>(resolve=>{
    if(!active.current) return resolve();
    pending.current.add(resolve);
    advance();
  }),[]);
}
