import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, FilePenLine, LockKeyhole, Plus } from 'lucide-react';
import type { AgentId, HubConfig } from '../../shared/types';
import type { ConsultationState } from '../../shared/consultations';
import type { WorkState } from '../../shared/workSessions';
import { agentMeta } from '../../shared/routing';
import { Panel } from '../deliverables/Panel';
import { AgentDot } from '../ui/Icons';
import { Button } from '../ui/Button';
import { useWorkbench } from './index';
import { matchesRoute, previousTasks, type Route } from './members';

export type PickerActions = {
  create: (route:Route)=>Promise<string>;
  consultationError?: string;
  workError?: string;
  retry: ()=>void;
};

type Props = {
  config:HubConfig;
  topics:ConsultationState;
  work?:WorkState;
  actions:PickerActions;
  initial?:string;
  close:()=>void;
  go:(page:Route['page'],id:string)=>void;
  lead:(fresh:boolean)=>void;
};

export function MemberPicker({config,topics,work,actions,initial,close,go,lead}:Props) {
  const shell=useWorkbench()!;
  const [only,filter]=useState(initial);
  const [choice,select]=useState<Route>();
  const [notice,notify]=useState('');
  const [pending,setPending]=useState(false);
  const locked=useRef(false);
  const mounted=useRef(false);
  useLayoutEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  const enabled=config.enabledAgents;
  const leader=config.lead;
  const name=(id:AgentId)=>agentMeta(id).name;
  const current=shell.lead.current;
  const latest=useRef(config);
  useLayoutEffect(()=>{latest.current=config;},[config]);
  const tasks=choice ? previousTasks(choice,topics,work) : [];
  const titles=new Set<string>();
  const duplicates=new Set<string>();
  for (const task of tasks) {
    if (titles.has(task.title)) duplicates.add(task.title);
    titles.add(task.title);
  }
  const possible=(route:Route)=>enabled.includes(route.id) && matchesRoute(route,topics,work) &&
    !(route.page==='work' ? actions.workError : actions.consultationError);
  const valid=choice && possible(choice);

  async function create(route:Route) {
    if (locked.current || !possible(route)) return;
    locked.current=true;
    notify('');
    setPending(true);
    try {
      const id=await actions.create(route);
      if (mounted.current) {
        if (!latest.current.enabledAgents.includes(route.id)) notify('项目成员已变化，请重新选择。');
        else go(route.page,id);
      }
    } catch (e) {
      if (mounted.current) notify(e instanceof Error ? e.message : '未能打开会话，请重新检查。');
    } finally {
      locked.current=false;
      if (mounted.current) setPending(false);
    }
  }
  function choose(route:Route) {
    if (locked.current || !possible(route)) return;
    notify('');
    if (previousTasks(route,topics,work).length) select(route);
    else void create(route);
  }

  return <Panel title={choice ? name(choice.id)+' · '+(choice.page==='work'?'修改副本':'单独讨论') : '想找谁帮忙？'} close={close}>
    {choice ? <>
      <p className="text-xs text-ink-secondary">继续已有会话会保留原来的记录和草稿。另开一件事会从当前项目开始。</p>
      {!valid && <p role="alert" className="text-warn">成员或项目状态已变化，请返回重新选择。</p>}
      <div className="max-h-[42vh] overflow-auto">
        {tasks.map(task=><button key={task.id} type="button" disabled={!valid || pending}
          className="w-full flex items-center gap-2 p-2.5 hover:bg-hover rounded-xl cursor-pointer disabled:opacity-50"
          onClick={()=>go(choice.page,task.id)}>
          <span className="flex-1 text-left truncate font-medium">继续「{task.title}」</span>
          {duplicates.has(task.title) && <span className="text-xs text-ink-muted shrink-0">
            {new Date(task.updated).toLocaleDateString()} · {task.id.slice(0,8)}
          </span>}
          <span className="shrink-0 text-xs text-ink-secondary">{task.status}</span><ArrowRight size={14}/>
        </button>)}
      </div>
      <div className="flex justify-between">
        <Button variant="ghost" disabled={pending} onClick={()=>{select(undefined);notify('');}}><ArrowLeft size={14}/>返回</Button>
        <Button disabled={!valid || pending} onClick={()=>void create(choice)}><Plus size={14}/>另开一件事</Button>
      </div>
    </> : <>
      {(!only || only===leader) && enabled.includes(leader) && <div className="bg-hover rounded-xl flex items-center gap-2 px-3 py-2">
        <button type="button" onClick={()=>lead(false)} disabled={pending || !current || shell.leadReady===false}
          className="flex flex-1 min-w-0 text-left items-center gap-2 cursor-pointer disabled:opacity-60">
          <AgentDot agent={leader}/>
          <span className="min-w-0">
            <strong className="block truncate">交给负责人 · {name(leader)}</strong>
            <span className="text-xs text-ink-secondary">{shell.leadReady===false ? '负责人暂未就绪' : '先讨论方案，确认后分工'}</span>
          </span>
        </button>
        {current?.canCreate && <Button size="sm" disabled={pending || current.busy || shell.leadReady===false}
          onClick={()=>lead(true)}>新主线</Button>}
      </div>}
      <div className="max-h-[53vh] overflow-y-auto divide-y divide-line">
        {enabled.filter(id=>!only || id===only).map(id=>{
          const consult=topics.members.find(m=>m.id===id);
          const worker=work?.members.find(m=>m.id===id);
          const read=consult && {page:'consult' as const,id,projectKey:topics.projectKey,fingerprint:consult.fingerprint};
          const write=worker && work && {page:'work' as const,id,projectKey:work.projectKey,fingerprint:worker.fingerprint};
          const canRead=read && possible(read);
          const canWrite=write && possible(write);
          const detail=consult?.engine==='native' ? '可按权限查看本项目' :
            consult?.engine==='api' ? '云端接收本次讨论和所选材料' :
            consult?.engine==='local' ? '本地讨论和所选材料' : '';
          return <div key={id} className="py-2">
            <div className="flex gap-2 items-center">
              <AgentDot agent={id}/>
              <span className="min-w-0 flex-1 truncate font-medium" title={name(id)}>{name(id)}</span>
              <Button size="sm" variant="ghost" disabled={pending || !canRead}
                aria-label={name(id)+' · 单独讨论'} onClick={()=>read && choose(read)}>
                <LockKeyhole size={12}/>讨论
              </Button>
              <Button size="sm" disabled={pending || !canWrite} aria-label={name(id)+' · 修改副本'}
                onClick={()=>write && choose(write)}><FilePenLine size={13}/>修改副本</Button>
            </div>
            <div className="text-xs text-ink-secondary pl-4 break-words">
              {canRead && <span>{canWrite ? '讨论只读' : '仅限只读讨论'} · {detail}</span>}
              {!canRead && !canWrite && !worker?.blocked && !consult?.blocked && <span>尚未确认可用能力</span>}
              {consult?.blocked && <p className="text-warn">讨论不可用 · {consult.blocked}</p>}
              {worker?.blocked && <p className="text-warn">修改不可用 · {worker.blocked}</p>}
            </div>
          </div>;
        })}
        {!enabled.length && <p className="text-ink-muted py-3">请先在项目团队中启用成员。</p>}
      </div>
      {only && !enabled.some(id=>id===only) && <p role="alert" className="text-xs text-warn">该成员已不在当前项目中。</p>}
      {only && <Button variant="ghost" disabled={pending} onClick={()=>filter(undefined)}><ArrowLeft size={14}/>全部成员</Button>}
      <p className="text-xs text-ink-secondary">选择后只打开输入框。单独讨论不会改文件，也不会自动带入主对话。</p>
    </>}
    {pending && <p role="status" className="text-xs text-ink-muted">正在打开会话…</p>}
    {(notice || actions.workError || actions.consultationError) && <div role="alert" className="text-xs text-warn break-all">
      {notice || actions.workError || actions.consultationError}
      <Button size="sm" variant="ghost" disabled={pending} onClick={()=>{notify('');actions.retry();}}>重新检查</Button>
    </div>}
  </Panel>;
}
