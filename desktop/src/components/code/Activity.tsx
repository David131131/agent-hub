import { useEffect, useState } from 'react';
import { Activity, ChevronDown, Files } from 'lucide-react';
import { tr } from '../../i18n';
import type { HubClient } from '../../shared/client';
import type { LiveFileTarget } from '../../shared/editor';
import type { Candidate, FileBook } from './book';

type Row = {path:string; deleted?:boolean};
export function FileActivity({book,client,pin,live,at,open}:{
  book:FileBook;
  client:HubClient;
  pin?:Candidate;
  live?:LiveFileTarget;
  at?:number;
  open:(path:string,deleted?:boolean)=>void;
}) {
  const [expanded,show] = useState(false);
  const [rows,set] = useState<Row[]>();
  const [error,warn] = useState(false);
  useEffect(() => {
    if (!live && (!expanded || !pin || !client.changeList)) return;
    if (!live) { set(undefined); warn(false); }
    let current = true;
    let waiting = false;
    async function read() {
      if (!current || waiting || document.hidden) return;
      waiting = true;
      try {
        let items:Row[];
        if (live) items = (await book.activity(live)).map(path=>({path}));
        else {
          const changes = await client.changeList!(pin!.runId);
          if (changes.head !== pin!.head) throw Error();
          items = changes.files.filter(f=>!f.binary && !f.restricted).map(f=>({path:f.name,deleted:f.status==='D'}));
        }
        if (current) { set(items); warn(false); }
      } catch { if (current) {warn(true);set([]);} }
      finally { waiting = false; }
    }
    void read();
    // A final event in a debounced burst may not advance the public clock.
    // Refresh only an expanded pane in an active working session.
    const timer = live && expanded ? window.setInterval(read,3000) : undefined;
    document.addEventListener('visibilitychange',read);
    return () => {current=false;clearInterval(timer);document.removeEventListener('visibilitychange',read);};
  },[book,client,live?.sessionId,live?.runId,pin?.runId,pin?.head,expanded,at]);
  if (!pin && !live) return null;
  const Icon = live ? Activity : Files;
  return <div className="shrink-0 border-b border-line text-[11px] text-ink-secondary" data-editor-activity="">
    <button type="button" className="cursor-pointer px-3 py-1.5 w-full flex gap-2 items-center hover:bg-hover"
      aria-label={live?tr("工作副本文件活动"):tr("候选改动")} aria-expanded={expanded} onClick={()=>show(v=>!v)}>
      <Icon size={13} className="shrink-0 text-activity"/>
      <span>{live?tr("工作副本文件活动"):tr("候选改动")}</span>
      <span className="truncate flex-1 text-left text-ink-muted">{live && rows?.length ? rows[0].path : pin?.head.slice(0,8)}</span>
      <ChevronDown size={12} className={expanded?'rotate-180':''}/>
    </button>
    {expanded && <div className="max-h-32 overflow-auto px-2 pb-1">
      {live && <p className="text-ink-muted px-1 pb-1">{tr("最近观察到的文件活动，最终改动以交付为准。")}</p>}
      {error ? <p className="text-warn">{tr("暂时无法核对文件，请重新打开。")}</p>
        : !rows ? <p>{tr("正在读取…")}</p>
        : !rows.length ? <p>{tr("暂无可查看的文本文件。")}</p>
        : rows.map(r=><button type="button" key={r.path} title={r.path}
            className="cursor-pointer w-full block truncate text-left px-1.5 py-1 font-mono hover:bg-hover rounded"
            onClick={()=>open(r.path,r.deleted)}>
            {r.deleted && <span className="text-err">{tr("删除")} · </span>}{r.path}
          </button>)}
    </div>}
  </div>;
}
