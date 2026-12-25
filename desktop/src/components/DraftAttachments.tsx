import {useEffect, useState} from 'react';
import {tr} from '../i18n/index.js';
import {X} from 'lucide-react';

// The draft stores text. A count allows an explicit warning on reopen without
// retaining file names, handles, local paths or copies of attachment contents.
export function DraftAttachments({scope,count}:{scope:string;count:number}) {
  const key='agent-hub:draft-attachments:'+scope;
  const [missing,setMissing]=useState(()=>{
    try {
      const previous=Number(localStorage.getItem(key));
      return !count && Number.isInteger(previous) && previous>0 && previous<=100 ? previous : 0;
    } catch {return 0;}
  });
  useEffect(()=>{
    try{
      if(count){
        localStorage.setItem(key,String(count));
        setMissing(0);
      }else if(!missing)localStorage.removeItem(key);
    }catch{/* Storage may be unavailable in browser previews. */}
  },[key,count,missing]);
  if(count||!missing)return null;
  return <div role="status" className="flex items-center gap-2 pb-2 text-xs text-warn">
    <span>{tr("此草稿先前有 {0} 个附件。如仍需要，请在发送前重新选择。",missing)}</span>
    <button type="button" className="ml-auto cursor-pointer p-1 hover:bg-hover rounded"
      aria-label={tr("关闭附件提醒")} onClick={()=>setMissing(0)}><X size={13}/></button>
  </div>;
}
