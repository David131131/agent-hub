import { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, ChevronRight, Clock3, Inbox, X } from 'lucide-react';
import { language, tr } from '../../i18n';
import type { GoalInboxAction, GoalInboxClient, GoalInboxState, GoalNotice } from '../../shared/goals';
import { Button } from '../ui/Button';
import { GroupSurface, hint, section } from '../workSessions/GroupSurface';

function label(kind: GoalNotice['kind']) {
  return { quiet:tr("长时间无活动"), decision:tr("需要决定"), assistance:tr("等待协助"), approval:tr("等待批准"),
    blocked:tr("遇到阻碍"), review:tr("等待审阅"), interrupted:tr("已中断"), budget:tr("用量提醒") }[kind];
}

export function GoalInbox({client,onOpen}:{client:GoalInboxClient;onOpen:(n:GoalNotice)=>void}) {
  const [state,set]=useState<GoalInboxState>();
  const [open,show]=useState(false);
  const [busy,wait]=useState(false);
  const [error,fail]=useState('');
  const [status,note]=useState('');
  const version=useRef(0);
  const writing=useRef(false);
  const owner=useRef(0);
  async function read(action: GoalInboxAction) {
    const write=action.type!=='list';
    if (writing.current) return;
    const instance=owner.current;
    const ticket=++version.current;
    if (write) { writing.current=true; wait(true); }
    fail('');
    note('');
    try {
      const next=await client.goalInbox(action);
      if (instance!==owner.current) return;
      if (ticket===version.current) set(next);
      if (action.type==='snooze') note(tr("15 分钟后如仍需处理，将再次提醒。"));
    } catch {
      if (instance===owner.current && (write || ticket===version.current)) fail(tr("待处理事项更新失败，请重试。"));
    } finally {
      if (write && instance===owner.current) { writing.current=false; wait(false); }
    }
  }
  useEffect(()=>{
    set(undefined);
    wait(false);
    writing.current=false;
    const off=client.onGoalInbox(next=>{ ++version.current; set(next); fail(''); });
    void read({type:'list'});
    return ()=>{ ++owner.current; ++version.current; off(); };
  },[client]);
  const count=state?.items.length ?? 0;
  return <>
    <button type="button" className="app-no-drag flex gap-2 w-full min-w-0 items-center text-[13px] px-2.5 py-1.5 text-ink-secondary hover:bg-hover rounded-lg cursor-pointer"
      aria-label={tr("待处理中心")} onClick={()=>{show(true);void read({type:'list'});}}>
      {state?.muted?<BellOff size={15}/>:<Bell size={15}/>}
      <span className="truncate">{tr("待处理中心")}</span>
      {!!count && <span className="ml-auto px-1.5 rounded bg-warn-soft text-warn text-xs tabular-nums">{count}</span>}
      {error && <span className="text-err">!</span>}
    </button>
    {open && <GroupSurface title={tr("待处理中心")} close={()=>show(false)}
      footer={<div className={hint}>{tr("打开只定位到目标。隐藏提醒不会取消任务或批准请求。")}</div>}>
      <div className="flex items-center gap-2">
        <strong className="flex-1">{tr("所有项目 · {0} 项",count)}</strong>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" disabled={busy||!state} checked={!!state?.muted}
            onChange={e=>void read({type:'mute',muted:e.target.checked})}/>{tr("持续开发勿扰")}
        </label>
      </div>
      {state?.muted && <p className={hint}>{tr("系统提醒已静音。待处理事项仍会显示在这里。")}</p>}
      {status && <p role="status" className={hint}>{status}</p>}
      {error && <p role="alert" className="text-err">{error} <Button size="sm" onClick={()=>void read({type:'list'})}>{tr("重试")}</Button></p>}
      {!state && !error && <p>{tr("正在读取提醒…")}</p>}
      {state && !count && <div className="text-center text-ink-secondary py-12"><Inbox className="mx-auto mb-2" size={24}/>{tr("暂无待处理的持续开发目标")}</div>}
      {state?.items.map(n=><article key={n.id} className={section}>
        <button className="cursor-pointer block w-full text-left space-y-1 rounded-lg hover:bg-hover p-1" type="button"
          onClick={()=>{show(false);onOpen(n);}}>
          <span className="flex gap-2 text-xs items-center text-ink-secondary">
            <span className="text-warn shrink-0">{label(n.kind)}</span>
            <span className="truncate" title={n.dir}>{n.dir.split(/[\\/]/).filter(Boolean).at(-1)||n.dir}</span>
            <time className="ml-auto shrink-0">{new Date(n.at).toLocaleString(language(),{dateStyle:'short',timeStyle:'short'})}</time>
          </span>
          <span className="flex items-center gap-2"><strong className="flex-1 min-w-0 line-clamp-2">{n.title}</strong><ChevronRight size={14}/></span>
          <span className="line-clamp-3 text-ink-secondary text-xs">{tr(n.message)}</span>
        </button>
        <div className="flex gap-2 justify-end flex-wrap">
          <Button variant="ghost" size="sm" disabled={busy} onClick={()=>void read({type:'snooze',id:n.id})}><Clock3 size={13}/>{tr("15 分钟后提醒")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={()=>void read({type:'dismiss',id:n.id})}><X size={13}/>{tr("隐藏此提醒")}</Button>
        </div>
      </article>)}
    </GroupSurface>}
  </>;
}
