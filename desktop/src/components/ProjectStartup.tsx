import { tr } from '../i18n/index.js';
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { OpeningDraft, ProjectChanges, ProjectEntry } from '../shared/types';
import type { HubClient } from '../shared/client';
import { Button } from './ui/Button';

export function useProjectStatus(client:HubClient, project:ProjectEntry|null, setProject:Dispatch<SetStateAction<ProjectEntry|null>>) {
  const dir = project?.path;
  const key = project?.projectKey;
  const [tick, retry] = useState(0);
  const refresh = useCallback(()=>retry(n=>n+1),[]);
  const [snapshot, set] = useState<{dir:string; key:string; tick:number; value:ProjectChanges}>();
  const [hidden,hide] = useState(false);
  useEffect(()=>{
    if (!dir || !key || !client.projectStatus) return;
    let active = true;
    hide(false);
    const apply = (values: Pick<ProjectEntry,'isGit'|'isClean'|'gitState'>) =>
      setProject(old=>old?.path===dir && old.projectKey===key ? {...old,...values} : old);
    apply({isGit:false,isClean:undefined,gitState:'checking'});
    void client.projectStatus(dir,key).catch(():ProjectChanges=>({kind:'unavailable'})).then(value=>{
      if(!active) return;
      set({dir,key,tick,value});
      apply({
        isGit:value.kind==='repository',
        isClean:value.kind==='repository'?value.clean:undefined,
        gitState:value.kind==='timeout'||value.kind==='unavailable'?'unavailable':undefined,
      });
    });
    return ()=>{active=false;};
  },[dir,key,tick,client,setProject]);
  const changes=snapshot && snapshot.dir===dir && snapshot.key===key && snapshot.tick===tick ? snapshot.value : undefined;
  const notice=!hidden && (changes?.kind==='timeout'||changes?.kind==='unavailable') && (
    <div role="status" className="flex items-center gap-2 px-4 py-1 text-xs bg-warn-soft text-warn">
      <span className="truncate flex-1">{project?.name}{changes.kind==='timeout'?tr(" 的 Git 状态检查超时"):tr(" 的 Git 状态暂时无法读取")}{tr("，尚未核实改动，仍可查看对话。")}</span>
      <Button size="sm" variant="ghost" onClick={refresh}>{tr("重新检查")}</Button>
      <Button size="sm" variant="ghost" onClick={()=>hide(true)}>{tr("稍后检查")}</Button>
    </div>
  );
  return {changes,refresh,notice};
}

// This screen has no dispatch or review controls. Only expose a draft for an
// already identified conversation, after migration and trust decisions.
export function OpeningProject({project,dir,client,cancel,runtimeReady,value,update}:{
  project?:ProjectEntry; dir:string; client:HubClient; cancel:()=>void; runtimeReady:boolean;
  value:(cid:string)=>string|undefined; update:(cid:string,text:string)=>void;
}) {
  const key=project?.projectKey;
  const [preview,show]=useState<OpeningDraft>();
  useEffect(()=>{
    if(!key||!client.openingDraft||!runtimeReady) return;
    let alive=true;
    const timer=setTimeout(()=>{
      void client.openingDraft!(dir,key).then(row=>{if(alive)show(row);}).catch(()=>{ /* openProject reports errors */ });
    },180);
    return ()=>{alive=false;clearTimeout(timer);};
  },[dir,key,client,runtimeReady]);
  return <div className="mx-auto flex flex-col gap-4 px-6 py-5 h-full max-w-3xl text-[13px]">
    <div className="flex gap-2 items-center">
      <strong className="truncate">{project?.name || tr("正在打开项目")}</strong>
      <span className="text-ink-secondary flex-1" role="status">
        {!runtimeReady?tr("正在准备运行环境…"):preview?tr("正在确认成员连接，可以先写草稿。"):tr("正在恢复上次对话…")}
      </span>
      <Button variant="ghost" size="sm" onClick={cancel}>{tr("稍后打开")}</Button>
    </div>
    {preview && <>
      <div className="flex-1 min-h-0 overflow-auto space-y-4 flex flex-col-reverse">
        {[...preview.recent].reverse().map(row=><div key={row.id} className="whitespace-pre-wrap break-words select-text">
          <p className="text-ink-muted mb-1 text-xs">{row.role==='user'?tr("你"):tr("上次对话")}</p>{row.content}
        </div>)}
      </div>
      <textarea aria-label={tr("负责人草稿")} rows={3} placeholder={tr("先写给负责人，连接就绪后再发送")}
        className="rounded-2xl border border-line bg-surface px-4 py-3 outline-none focus:border-line-strong resize-none"
        value={value(preview.conversationId)??preview.text} maxLength={500000}
        onChange={event=>update(preview.conversationId,event.target.value)}/>
    </>}
  </div>;
}
