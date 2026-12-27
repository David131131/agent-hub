import { tr } from '../../i18n/index.js';
import { groupOf, outdated } from '../workSessions/groups';
import { PageContext, TitleSlot, useWorkbench, useWorkbenchTarget, workTarget } from '../workbench';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, BriefcaseBusiness, ChevronRight, ListTodo, MessageCircle, MessageSquarePlus, Search, Users } from 'lucide-react';
import type { ConsultationMember, ConsultationProps, ConsultationState, ConsultationTopic } from '../../shared/consultations';
import type { WorkSessionProps } from '../../shared/workSessions';
import { boundTo, matchesRoute, type Route } from '../workbench/members';
import { TeamStudio } from '../workbench/TeamStudio';
import { SessionSwitcher } from './SessionSwitcher';
import { active, findWork } from '../workSessions/model';
import { useWorkState, type Channel } from '../workSessions/useWorkState';
import { WorkSessionWorkspace } from '../workSessions/WorkSessionWorkspace';
import { verifiedTarget } from '../../shared/setup';
import { Button } from '../ui/Button';
import { AgentDot } from '../ui/Icons';
import { AgentSprite } from '../pixel/AgentSprite';
import { useMascotMode, shouldShowMascot } from '../pixel/registry';
import { binding, busy, matches, memberDetail, phaseLabel, workers } from './model';
import { useConsultations } from './useConsultations';
import { useDrafts } from './useDrafts';
import { TopicView } from './TopicView';

type WorkspaceProps = ConsultationProps & { work?: WorkSessionProps };

export function ConsultationWorkspace(props: WorkspaceProps) {
  return <Project key={props.dir} {...props}/>;
}

function Project(props: WorkspaceProps) {
  const { dir, client, children, focus, workspace, onBoard } = props;
  const session = useConsultations(dir, client);
  const { state, error, refresh } = session;
  const work = props.work?.dir === dir ? props.work : undefined;
  const channel = useWorkState(dir, work?.client);
  const [workId, pickWork] = useState<string>();
  const sessions = channel.state?.sessions ?? [];
  const chosen = workId ?? (sessions.find(s => active(s.rounds.at(-1))) ?? sessions[0])?.id ?? '';
  const resolved = findWork(sessions, chosen);
  const [page, setPage] = useState<'lead' | 'consult' | 'work'>('lead');
  const open = page === 'consult';
  const working = page === 'work' && !!work;
  const [selected, select] = useState<string>();
  const intent = useRef(0);
  const project = useRef<string | undefined>(undefined);
  const running = state?.topics.find(busy);
  const tasks = workers(workspace);

  function navigate(visible: boolean, id = selected) {
    intent.current++;
    setPage(visible ? 'consult' : 'lead');
    select(id);
  }

  useLayoutEffect(() => {
    if (!state || project.current === state.projectKey) return;
    if (project.current) {
      navigate(false);
      select(undefined);
    }
    project.current = state.projectKey;
  }, [state?.projectKey]);

  const conversation = useRef(workspace.conversationId);
  useLayoutEffect(() => {
    if (conversation.current !== workspace.conversationId) navigate(false);
    conversation.current = workspace.conversationId;
  }, [workspace.conversationId]);
  useLayoutEffect(() => {
    if (working && workId === undefined && channel.ready) pickWork(chosen);
  }, [working, chosen, workId, channel.ready]);

  function showWork() {
    intent.current++;
    setPage('work');
  }

  // External chat focus wins if both notifications arrive together.
  useLayoutEffect(() => {
    if (work?.focus) { pickWork(work.focus.id); showWork(); }
  }, [work?.focus?.nonce, work?.focus?.id]);

  // A nonce is a single navigation request, never a persistent selected value.
  useLayoutEffect(() => {
    if (!focus) return;
    navigate(!!focus.id, focus.id || selected);
    if (focus.id) void refresh();
  }, [focus?.nonce, focus?.id]);

  function go(id: string) { navigate(true, id); }
  const selectedId = selected ?? running?.id ?? state?.topics[0]?.id ?? '';
  const current = working ? 'work:' + (resolved?.id ?? chosen) :
    open ? 'consult:' + selectedId : 'lead:' + workspace.conversationId;
  const shell=useWorkbench();
  // A member request must never turn into a new lead when listing fails.
  const unavailablePicker = !!(shell?.config && !state && error && shell.command?.type==='new');
  useLayoutEffect(()=>{
    if (unavailablePicker) shell?.consume();
  },[unavailablePicker,shell?.consume]);
  const visibleTopic=state?.topics.find(t=>t.id===selectedId);
  const latest=resolved?.rounds.at(-1);
  const group = resolved && channel.state && groupOf(channel.state,resolved.id);
  const combination = group?.combination;
  const combinationKey = channel.state && group && combination && !outdated(channel.state,group)
    ? JSON.stringify([combination.id,combination.head,combination.phase]) : undefined;
  useWorkbenchTarget(!shell || (!state && !working) ? undefined :
    working && resolved ? {...workTarget(dir,resolved,latest),live:active(latest),combinationKey,
      ...(shell.editor && {recipient:resolved.member.label,activityAt:latest?.live?.lastFileAt})} :
      {dir,kind:page,id:working?'':open ? visibleTopic?.id ?? '' : workspace.conversationId,
        ...(shell.editor && open && {recipient:visibleTopic?.member.name})});
  const tab = (active: boolean) => 'shrink-0 rounded-lg px-3 h-7 inline-flex items-center gap-1.5 font-medium cursor-pointer ' +
    (active ? 'bg-active text-ink' : 'text-ink-secondary hover:bg-hover');
  async function createFor(route:Route) {
    const version=intent.current;
    const current=session.current.current;
    if (!current || !matchesRoute(route,current,channel.current.current))
      throw Error(tr("成员配置已变化，请重新选择。"));
    const previous=route.page==='work' ? channel.current.current?.sessions : current.topics;
    const command={type:'create' as const,projectKey:route.projectKey,member:route.id,fingerprint:route.fingerprint};
    const created=route.page==='work'
      ? (await channel.change(command)).sessions[0]
      : (await session.change(command)).topics[0];
    const topics=session.current.current;
    const updated=channel.current.current;
    const entries=route.page==='work' ? updated?.sessions : topics?.topics;
    if (intent.current!==version) throw Error(tr("当前会话已变化，请从列表查看新会话。"));
    if (!created || previous?.some(row=>row.id===created.id) || !topics || !matchesRoute(route,topics,updated) || !boundTo(created.member,route) ||
        !entries?.some(row=>row.id===created.id && boundTo(row.member,route)))
      throw Error(tr("无法确认新会话的成员，请重新查看列表。"));
    return created.id;
  }
  const switcher=state && <SessionSwitcher key={'sessions:'+state.projectKey} dock={props.sessionDock} workspace={workspace}
        state={state} work={channel.state} pickerActions={{
          create:createFor, consultationError:error,
          workError:work ? channel.error || (!channel.ready ? tr("正在读取可修改项目的成员…") : '') : undefined,
          retry:()=>{void refresh();if(work)void channel.refresh();},
        }} hasWork={!!work} waitingForWork={!!work && !channel.state && !channel.error} current={current} intent={intent}
        ready={!error && (!work || channel.ready)} open={entry => {
          if (entry.page === 'work') { pickWork(entry.id); showWork(); }
          else if (entry.page === 'consult') go(entry.id);
          else navigate(false);
        }}/>;
  const memberPage = shell && (state || !error || open || working || unavailablePicker) ? page : null;
  return <PageContext.Provider value={memberPage}>
  <div className="h-full min-h-0 flex flex-col text-ink" data-consultations="">
    {!shell && <nav aria-label={tr("对话工作区")} className="app-no-drag shrink-0 flex items-center gap-1 px-3 py-1.5 border-b border-line text-xs">
      <button className={tab(!open && !working)} aria-pressed={!open && !working} onClick={() => navigate(false)}>
        <MessageCircle size={14}/>{tr("Lead 主对话")}
      </button>
      <button className={tab(open)} aria-pressed={open} onClick={() => go(selectedId)}>
        <Users size={14}/>{tr("独立咨询")}
      </button>
      {work && <button className={tab(working)} aria-pressed={working} onClick={showWork}>
        <BriefcaseBusiness size={14}/>{tr("工作会话")}
      </button>}
      {switcher}
      {(running || !!tasks.length) && <div className="flex gap-2 items-center text-xs px-3">
      {running && <button className="truncate text-activity cursor-pointer hover:underline px-1"
        onClick={() => go(running.id)}>{running.member.name} · {phaseLabel[running.phase]}</button>}
      {!!tasks.length && <Button className="ml-auto shrink-0" variant="ghost" size="sm" onClick={onBoard}>
        <ListTodo size={14}/>{tr("原任务 · ")}{tasks.length}<ArrowUpRight size={13}/>
      </Button>}
    </div>}
    </nav>}
    {shell && switcher}
    {memberPage && <TeamStudio workspace={workspace} sessions={sessions} topics={state?.topics}
      compact={shell?.inspectOpen} onOpen={target => {
        switch (target.kind) {
          case 'lead': navigate(false); break;
          case 'board': onBoard(); break;
          case 'consult': go(target.id); break;
          case 'work': pickWork(target.id); showWork(); break;
        }
      }}/>}
    {shell && !state && error && <div role="alert" className="px-4 py-2 text-xs bg-warn-soft text-warn">
      {tr("暂时无法读取会话。")}{error}
      <Button size="sm" variant="ghost" onClick={refresh}>{tr("重新读取")}</Button>
      {working || open ? <Button size="sm" onClick={()=>navigate(false)}>{tr("回主线")}</Button> :
        work && <Button size="sm" onClick={showWork}>{tr("打开工作会话")}</Button>}
    </div>}
    {shell && ((working && !resolved) || (open && !visibleTopic)) && <TitleSlot>
      <span className="text-ink-muted">{working?tr("工作"):tr("咨询")}</span>
      <span className="font-medium text-[13px]">{working?tr("选择执行成员"):tr("选择咨询成员")}</span>
    </TitleSlot>}
    <div className={open || working ? 'hidden' : 'flex-1 min-h-0'} inert={open || working}>{children}</div>
    {work && <WorkSessionWorkspace {...work} channel={channel} selected={chosen} select={pickWork} visible={working} compact={!!props.sessionDock}
      reviewers={error ? [] : state?.members}
      onAssistance={requestId => { navigate(false); work.onAssistance(requestId); }}/>}
    {open && (error || state?.warning || !state) && <div role="status"
      className="px-4 py-2 text-xs bg-warn-soft text-warn max-h-20 overflow-auto break-all shrink-0">
      {error || state?.warning || tr("正在读取话题…")}
      {(error || state?.warning) && <Button className="ml-2" size="sm" onClick={refresh}>{tr("刷新")}</Button>}
    </div>}
    {state && <Topics key={state.projectKey} {...props} session={session} state={state} open={open}
      workChannel={work ? channel : undefined} onOpenWork={work ? id=>{pickWork(id);showWork();} : undefined}
      selected={selectedId} go={go} intent={intent} lead={() => navigate(false)}/>}
  </div></PageContext.Provider>;
}

type DeskProps = ConsultationProps & {
  workChannel?: Channel;
  onOpenWork?: (id: string) => void;
  session: ReturnType<typeof useConsultations>; state: ConsultationState; open: boolean;
  selected: string; go: (id: string) => void; intent: {current: number}; lead: () => void;
};

function Topics({ state, session, workChannel, onOpenWork, intent, go, lead, open, selected, workspace, statuses, onBoard, onBringBack, sessionDock }: DeskProps) {
  const shell=useWorkbench();
  const { projectKey, topics } = state;
  const drafts = useDrafts(projectKey, session.change);
  const [listOpen, showList] = useState(false);
  const [query, search] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, fail] = useState('');
  const [pending, setPending] = useState('');
  const [stopping, setStopping] = useState(false);
  const action = useRef(false);
  const stopLock = useRef(false);
  const creatingNow = useRef(false);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useLayoutEffect(() => {
    fail('');
    if (open && selected) search('');
  }, [open, selected]);
  if (!open) return null;
  const topic = topics.find(t => t.id === selected);
  const list = topics.filter(t => matches(t, query));

  async function act(id: string, operation: () => Promise<void>, stop = false) {
    // A running notification with a request ID can precede the send acknowledgement.
    const lock = stop ? stopLock : action;
    if (lock.current) return;
    const version = intent.current;
    lock.current = true;
    if (stop) setStopping(true);
    else setPending(id);
    fail('');
    try {
      await operation();
    } catch (e) {
      if (alive.current && version === intent.current) fail((e as Error).message || tr("操作未完成，请检查话题。"));
    } finally {
      lock.current = false;
      if (alive.current) {
        if (stop) setStopping(false);
        else setPending('');
      }
    }
  }

  async function bringBack(text: string) {
    const version = intent.current;
    try {
      await onBringBack(text);
      if (alive.current && version === intent.current) lead();
    } catch (e) {
      if (alive.current && version === intent.current) {
        fail(tr("未能追加到 Lead 草稿。") + (e instanceof Error ? e.message : tr("请检查主对话的输入模式。")));
      }
    }
  }

  async function create(member: ConsultationMember) {
    if (creatingNow.current || member.blocked || session.error) return;
    const version = intent.current;
    creatingNow.current = true;
    setCreating(true);
    fail('');
    try {
      const result = await session.change({ type: 'create', projectKey, member: member.id, fingerprint: member.fingerprint });
      if (version !== intent.current || !alive.current) return;
      const first = result.topics[0];
      if (!first || first.member.id !== member.id || first.member.fingerprint !== member.fingerprint) {
        throw Error(tr("未找到刚创建的话题，请刷新列表。"));
      }
      search('');
      go(first.id);
    } catch (e) {
      if (version === intent.current && alive.current) fail((e as Error).message);
    } finally {
      creatingNow.current = false;
      if (alive.current) setCreating(false);
    }
  }

  return <div className="app-no-drag flex flex-1 min-h-0 text-xs" data-topics="">
    {!shell && (!sessionDock || listOpen) && <aside className="flex flex-col w-[clamp(172px,19vw,252px)] shrink-0 border-r border-line bg-sidebar p-2.5 gap-2">
      <Button size="md" className="w-full" onClick={() => { search(''); go(''); }}>
        <MessageSquarePlus size={14}/>{tr("新话题")}
      </Button>
      <label className="flex items-center gap-1.5 px-2 py-1.5 text-ink-muted rounded-lg focus-within:bg-surface">
        <Search size={14} className="shrink-0"/>
        <input type="search" value={query} aria-label={tr("搜索话题")} placeholder={tr("搜索成员、话题或正文")}
          onChange={e => search(e.target.value)} className="min-w-0 w-full text-ink outline-none placeholder:text-ink-muted"/>
      </label>
      <div className="flex-1 min-h-0 overflow-auto space-y-1">
        {list.map(t => <TopicRow key={t.id} topic={t} active={selected === t.id} onClick={() => go(t.id)}
          old={binding(t, state).badge} draft={!!drafts.text(t) || drafts.files.has(t.id)} />)}
        {!list.length && <p className="p-2 text-ink-muted">{topics.length ? tr("没有匹配的话题") : tr("暂无话题")}</p>}
      </div>
    </aside>}
    <div className="flex-1 min-w-0 flex flex-col">
      {!shell && sessionDock && <div className="flex gap-1 px-3 pt-1.5 shrink-0">
        <Button variant="ghost" size="sm" aria-pressed={listOpen} onClick={() => showList(!listOpen)}><Search size={13}/>{tr("话题列表")}</Button>
        <Button variant="ghost" size="sm" onClick={() => { search(''); go(''); }}><MessageSquarePlus size={13}/>{tr("新话题")}</Button>
      </div>}
      {error && <p role="alert" className="px-4 py-2 text-err break-all max-h-20 overflow-auto shrink-0">{error}</p>}
      {topic ? <TopicView key={topic.id} {...{ workChannel, onOpenWork, visible:open, state, topic, session, drafts, workspace, create, creating, act, pending, stopping }}
        onDeleted={() => go('')} onBringBack={bringBack} jump={go}/>
      : <div className="flex-1 min-h-0 overflow-auto">
        <div className="mx-auto max-w-2xl p-5">
          {selected && <p role="status" className="text-warn mb-3">{tr("找不到此话题，可能已被删除。")}
            <Button size="sm" onClick={session.refresh}>{tr("重新加载")}</Button></p>}
          <h2 className="text-base font-semibold">{tr("想问哪位成员？")}</h2>
          <p className="mt-1 mb-4 leading-relaxed text-ink-secondary">
            {tr("仅限只读咨询，不影响原任务。可在总览中查看原任务。发送问题后才会调用模型。")}
          </p>
          <div className="divide-y divide-line">
            {state.members.map(member => <MemberRow key={member.id} member={member} workspace={workspace}
              ready={statuses.some(s => verifiedTarget(s, member.id, member.model))}
              disabled={creating || !!session.error} onBoard={onBoard} create={create}/>)}
          </div>
          {!state.members.length && <p className="py-4 text-ink-secondary">{tr("暂无可咨询的成员，请先检查团队配置。")}</p>}
        </div>
      </div>}
    </div>
  </div>;
}

function TopicRow({ topic, active, onClick, old, draft }: {
  topic: ConsultationTopic; active: boolean; onClick: () => void; old?: string; draft: boolean;
}) {
  return <button aria-current={active ? 'true' : undefined} title={topic.title}
    className={'w-full p-2.5 text-left rounded-lg cursor-pointer ' + (active ? 'bg-active' : 'hover:bg-hover')} onClick={onClick}>
    <span className="flex items-center gap-1.5 text-[11px] text-ink-secondary">
      <AgentDot agent={topic.member.id} size="xs"/><span className="truncate">{topic.member.name}</span>
      <span className={'ml-auto shrink-0 ' + (busy(topic) ? 'text-activity' : 'text-ink-muted')}>
        {busy(topic) ? phaseLabel[topic.phase] : old || (draft ? tr("草稿") : phaseLabel[topic.phase])}
      </span>
    </span>
    <span className="block truncate font-medium text-[13px] mt-1">{topic.title}</span>
  </button>;
}

function MemberRow({ member, workspace, ready, disabled, onBoard, create }: {
  member: ConsultationMember; workspace: ConsultationProps['workspace']; ready: boolean; disabled: boolean;
  onBoard: () => void; create: (member: ConsultationMember) => void;
}) {
  const task = workers(workspace).find(t => t.agent === member.id);
  const mascot = shouldShowMascot(useMascotMode(), !!task);
  const start = () => create(member);
  const blocked = disabled || !!member.blocked;
  return <div className="flex gap-2 items-center py-2.5">
    <button className="flex-1 min-w-0 flex items-center gap-2 rounded-lg text-left cursor-pointer py-1 hover:bg-hover disabled:cursor-default"
      onClick={task ? onBoard : start} disabled={!task && blocked}>
      {mascot ? <AgentSprite agent={member.id} size={38}/> : <AgentDot agent={member.id}/>}
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium break-all">{member.name}
          {ready && <span className="ml-2 text-ok text-[11px]">{tr("已测试")}</span>}
        </span>
        <span className="block text-ink-secondary break-all">{memberDetail(member)}</span>
        {task && <span className="flex gap-1 items-center text-activity mt-1">
          <span className="truncate">{tr("查看原任务 · ")}{task.task.title}</span><ArrowUpRight size={13} className="shrink-0"/>
        </span>}
        {member.blocked && <span className="block text-warn break-all">{tr(member.blocked)}</span>}
      </span>
    </button>
    <Button size="sm" variant="ghost" className="shrink-0" onClick={start} disabled={blocked}
      aria-label={tr("独立咨询 ") + member.name}>{tr("独立咨询")}<ChevronRight size={13}/></Button>
  </div>;
}
