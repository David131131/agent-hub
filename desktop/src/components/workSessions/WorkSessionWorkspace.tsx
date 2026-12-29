import { queued } from './progress';
import { SourceReceiver } from '../inspection/SourceDraft';
import { maxPrompt as sourceLimit } from './model';
import { tr } from '../../i18n/index.js';
import { Fragment, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { WorkDraftAction } from '../inspection/ContinueHere';
import { RoundActions } from '../inspection/RoundActions';
import { TitleSlot, useWorkbench, workTarget, type WorkbenchTarget } from '../workbench';
import { Square } from 'lucide-react';
import { ArrowRight, FolderPlus, PanelRight, Pencil, RefreshCw, Search } from 'lucide-react';
import type { WorkMember, WorkRound, WorkSession, WorkSessionProps, WorkState } from '../../shared/workSessions';
import { validationDraft } from './validationDraft';
import { AgentDot } from '../ui/Icons';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { AgentSprite } from '../pixel/AgentSprite';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import { active, findWork, matching, modelLabel, forkRequest } from './model';
import { failure, type Channel } from './useWorkState';
import { useWorkDrafts } from './useWorkDrafts';
import { GroupBar } from './GroupBar';
import { badge, groupOf } from './groups';
import type { ConsultationMember } from '../../shared/consultations';
import { Composer, type Actions } from './Composer';
import { ProjectFiles } from './ProjectFiles';
import { agentMeta } from '../../shared/routing';
import { WorkIdentity } from '../workbench/WorkIdentity';
import { nextWork, sameFollowUp, type FollowUpRequest } from './followUp';
import { DockedScene, WorkScene } from './WorkScene';
import { CandidateReview } from './CandidateReview';
import { RecheckResults } from './RecheckResults';
import { repairBrief } from '../../shared/repairBrief';
import { appendRecovery } from './recovery';
import { ActivityClock, CheckActivity, Phase, RoundView } from './RoundView';

type Props = WorkSessionProps & {
  visible: boolean; reviewers?: ConsultationMember[]; channel: Channel;
  selected: string; select: (id: string) => void; compact?: boolean;
};

export function WorkSessionWorkspace(props: Props) {
  const { visible, focus, channel } = props;
  const { state, ready, error, refresh } = channel;
  useLayoutEffect(() => {
    if (focus && visible && ready) void refresh();
  }, [focus?.nonce, focus?.id, visible]);

  // Keep local edits mounted while avoiding a flash of stale work on re-entry.
  const show = visible && (ready || !!error);
  return <>
    {visible && (!ready || state?.warning) && <div role="status"
      className="app-no-drag max-h-20 overflow-auto bg-warn-soft text-warn text-xs px-4 py-2 break-all shrink-0">
      {error ? tr("读取工作会话失败 · ") + error : state?.warning || tr("正在读取工作会话…")}
      {(error || state?.warning) && <Button size="sm" className="ml-2" onClick={refresh}>{tr("重新连接")}</Button>}
    </div>}
    {state && <Desk key={state.projectKey} {...props} visible={show} state={state} channel={channel}/>}
  </>;
}

function Desk({ visible, selected, select, compact, state, channel, focus, onReview, onAssistance, reviewers, onConsultDraft, onLeadDraft, onPreview, evidence, onClearEvidence }: Props & {state:WorkState}) {
  const { sessions, projectKey } = state;
  const shell=useWorkbench();
  useLayoutEffect(()=>{if(shell)showScene(false);},[shell?.inspectOpen,selected]);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const drafts = useWorkDrafts(projectKey,channel.change);
  const [wide, setWide] = useState(() => window.innerWidth >= 1360);
  const [scene, showScene] = useState<boolean | undefined>();
  const [list, showList] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia('(min-width: 1360px)');
    const resize = () => { setWide(media.matches); showScene(undefined); };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const opened = shell ? !!scene && !shell.inspectOpen : scene ?? wide;
  const [query, search] = useState('');
  const [error, fail] = useState('');
  const locks = useRef(new Set<string>()).current;
  const [, renderLocks] = useReducer(n => n + 1, 0);
  const intent = useRef(0);

  function go(id:string) {
    intent.current++;
    fail('');
    select(id);
    showList(false);
    search('');
  }

  useLayoutEffect(() => {
    intent.current++;
    fail('');
    search('');
    if (!wide) showScene(false);
  }, [selected, visible, wide]);
  useLayoutEffect(() => {
    return () => { intent.current++; };
  }, [visible]);

  useLayoutEffect(() => { fail(''); }, [evidence?.file]);

  // Notifications may address a combination. Pin its session before a new
  // combination replaces that run ID or the group is dissolved.
  const selectedGroup = state.groups?.find(g => g.id === selected || g.combination?.id === selected);
  const targetId = selectedGroup?.ids.find(id=>sessions.some(s=>s.id===id));
  useLayoutEffect(() => {
    if (targetId) select(targetId);
  }, [targetId,selected]);

  if (!visible) return null;
  const session = selected ? findWork(sessions,targetId ?? selected) : undefined;
  const pending = session ? (locks.has(session.id) ? session.id : '') : (locks.has('create') ? 'create' : '');
  const stoppingRound = (s: WorkSession) => locks.has('stop:' + s.id + ':' + s.rounds.at(-1)?.id);
  const stopping = !!session && stoppingRound(session);
  const matches = sessions.filter(s => matching(s,query));

  const act: Actions['act'] = async (id, operation, stop=false) => {
    const key = stop ? 'stop:' + id + ':' + sessions.find(s => s.id === id)?.rounds.at(-1)?.id : id;
    if (locks.has(key)) return;
    locks.add(key);
    renderLocks();
    const version = intent.current;
    fail('');
    try {
      await operation();
    } catch (e) {
      if (version === intent.current) fail(failure(e));
    } finally {
      locks.delete(key);
      renderLocks();
    }
  };

  function create(member: WorkMember) {
    if (member.blocked || !channel.ready) return;
    const version = intent.current;
    act('create',async () => {
      const snapshot = await channel.change({ type:'create',projectKey,member:member.id,fingerprint:member.fingerprint });
      if (version !== intent.current) return;
      const first = snapshot.sessions[0];
      if (!first || first.member.id !== member.id || first.member.fingerprint !== member.fingerprint) {
        throw Error(tr("新会话的成员信息已变化，请刷新后核对。"));
      }
      go(first.id);
    });
  }

  function fork(command:NonNullable<ReturnType<typeof forkRequest>>) {
    const version=intent.current;
    act(command.id,async()=>{
      await drafts.flush(command.id);
      if (version!==intent.current) return;
      if (drafts.error(command.id)) throw Error(tr("原草稿尚未保存，请先重新保存。"));
      const latest=channel.current.current;
      const source=latest?.sessions.find(s=>s.id===command.id);
      const pin=latest && source && forkRequest(latest,source);
      if (!pin || pin.projectKey!==command.projectKey || pin.candidateId!==command.candidateId ||
        pin.head!==command.head || pin.fingerprint!==command.fingerprint) throw Error(tr("原候选已变化，请重新核对。"));
      const next=await channel.change(command);
      if (version!==intent.current) return;
      const first=next.sessions[0];
      const from=first?.forkedFrom;
      if (!from || first.member.fingerprint!==command.fingerprint || first.member.id!==source?.member.id ||
        from.sessionId!==command.id || from.head!==command.head || from.candidateId!==command.candidateId ||
        sessions.some(s=>s.id===first.id)) throw Error(tr("无法确认新会话来源，请刷新工作会话。"));
      go(first.id);
    });
  }

  function followUp(command: FollowUpRequest) {
    const version = intent.current;
    const id = command.source.sessionId;
    act(id, async () => {
      await drafts.flush(id);
      if (version !== intent.current) return;
      if (drafts.error(id)) throw Error(tr("原草稿尚未保存，请先重新保存。"));
      const current = channel.current.current;
      const original = current?.sessions.find(s => s.id === id);
      const check = current && original && nextWork(current, original, command.expectedNote);
      if (!check || !sameFollowUp(command.source, check.source) || command.projectKey !== check.projectKey ||
          check.fingerprint !== command.fingerprint || (command.expectedNote !== undefined &&
            original?.draft !== command.expectedNote)) throw Error(tr("源版本或成员已变化，请刷新后再试。"));
      const updated = await channel.change(command);
      if (version !== intent.current) return;
      const first = updated.sessions[0];
      if (!first || first.id === id || updated.projectKey !== command.projectKey ||
          first.rounds.length || first.candidateId || !sameFollowUp(first.followUpOf, command.source) ||
          first.member.id !== original?.member.id || first.member.fingerprint !== command.fingerprint ||
          (command.expectedNote !== undefined && first.draft !== command.expectedNote))
        throw Error(tr("项目或会话切换后未能定位草稿，请从会话列表查看。"));
      go(first.id);
    });
  }

  function inspectVersion(id:string, tab:'changes'|'preview') {
    if (!shell?.onInspect || !shell.dir || !session) return false;
    const combo = groupOf(state,session.id)?.combination;
    if (combo?.id === id && combo.head && shell.target?.combinationKey) {
      shell.onInspect({...workTarget(shell.dir,session),group:true,runId:id,head:combo.head,
        combinationKey:shell.target.combinationKey,tab});
      return true;
    }
    const round = session.rounds.find(r=>r.id===id);
    if (!round?.head) return false;
    shell.onInspect({...workTarget(shell.dir,session,round),tab});
    return true;
  }

  const previewVersion = onPreview && ((id:string)=>{
    if (!inspectVersion(id,'preview')) onPreview(id);
  });

  function review(id:string) {
    if (!channel.ready) return fail(tr("请重新连接并核对工作版本。"));
    try { if (!inspectVersion(id,'changes')) onReview(id); } catch (e) { fail(failure(e)); }
  }

  return <div data-work-sessions="" className="app-no-drag flex flex-1 min-h-0 min-w-0 text-xs text-ink">
    {!shell && (!compact || list) && <aside className="w-[clamp(174px,19vw,252px)] flex flex-col shrink-0 p-2.5 gap-2 bg-sidebar border-r border-line">
      <Button onClick={() => go('')}><FolderPlus size={14}/>{tr("新建工作会话")}</Button>
      <label className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-ink-muted focus-within:bg-surface">
        <Search size={14} className="shrink-0"/>
        <input type="search" aria-label={tr("搜索工作会话")} placeholder={tr("搜索成员、任务或会话")} className="min-w-0 w-full text-ink outline-none"
          value={query} onChange={e => search(e.target.value)}/>
      </label>
      <div className="flex-1 min-h-0 overflow-auto space-y-1">
        {matches.map(s => <button key={s.id} title={s.title} aria-current={session?.id === s.id ? 'true' : undefined}
          className={'block w-full text-left p-2.5 rounded-lg cursor-pointer ' + (session?.id === s.id ? 'bg-active' : 'hover:bg-hover')}
          onClick={() => go(s.id)}>
          <span className="flex items-center gap-1.5 text-[11px] text-ink-secondary">
            {groupOf(state,s.id) && <strong className="text-activity">{badge(groupOf(state,s.id)!,s.id)}</strong>}
            <AgentDot agent={s.member.id} size="xs"/><span className="flex-1 truncate">{s.member.label}</span>
            <Phase round={s.rounds.at(-1)}/>
          </span>
          <span className="block truncate font-medium text-[13px] mt-1">{s.title}</span>
          {!!drafts.text(s) && <span className="text-[11px] text-ink-muted">{tr("有草稿")}</span>}
        </button>)}
        {!matches.length && <p className="text-ink-muted p-2">{sessions.length ? tr("未找到相关会话") : tr("项目尚无工作会话")}</p>}
      </div>
      <div className="flex items-center text-ink-secondary pl-1 gap-1">
        <span className="flex-1">{tr("今日")}{state.remaining != null ? tr("剩余 ") + state.remaining + tr(" 次") : state.warning || !channel.ready ? tr("额度待核对") : tr("未设调用上限")}</span>
        <Button size="sm" variant="ghost" aria-label={tr("刷新工作会话")} onClick={channel.refresh}><RefreshCw size={13}/></Button>
      </div>
    </aside>}
    <section className="flex-1 flex flex-col min-w-0 min-h-0">
      {!shell && compact && <div className="flex gap-1 items-center text-ink-secondary px-3 pt-1.5 shrink-0">
        <Button size="sm" variant="ghost" aria-pressed={list} onClick={() => showList(!list)}><Search size={13}/>{tr("会话列表")}</Button>
        <Button variant="ghost" size="sm" onClick={() => go('')}><FolderPlus size={13}/>{tr("新建工作会话")}</Button>
        <span className="ml-auto truncate">{state.remaining != null ? tr("今日剩余 ") + state.remaining + tr(" 次") :
          state.warning || !channel.ready ? tr("额度待核对") : tr("今日未设调用上限")}</span>
        <Button size="sm" variant="ghost" aria-label={tr("刷新工作会话")} onClick={channel.refresh}><RefreshCw size={13}/></Button>
      </div>}
      {error && <p role="alert" className="shrink-0 max-h-16 overflow-auto text-err break-all px-4 py-2">{error}</p>}
      {session ? <div className="flex flex-col flex-1 min-h-0" key={session.id}>
        {visible && shell?.dir && channel.ready && !pending && <SourceReceiver dir={shell.dir} kind="work"
          id={session.id} draft={drafts.text(session)} limit={sourceLimit} update={value=>drafts.update(session.id,value)}/>}
        <TitleSlot><SessionHeader session={session}
          currentMember={state.members.some(m=>m.id===session.member.id && m.fingerprint===session.member.fingerprint)}
          files={shell?.editor ? undefined : <ProjectFiles member={session.member.label} disabled={!channel.ready || !!pending}
          draft={drafts.text(session)} update={value=>drafts.update(session.id,value)}/>} opened={opened} toggle={() => showScene(!opened)} disabled={!!pending || !channel.ready} rename={title => act(session.id,async () => {
          await channel.change({type:'rename',projectKey,id:session.id,title});
        })}/>
          {shell && <Button size="sm" variant="ghost" aria-label={tr("刷新工作会话")}
            title={state.remaining!=null?tr("今日剩余 ")+state.remaining+tr(" 次"):tr("刷新工作会话")} onClick={channel.refresh}>
            <RefreshCw size={13}/></Button>}
          {shell && active(session.rounds.at(-1)) && <Button variant="danger" size="sm" className="shrink-0"
            disabled={stopping || session.rounds.at(-1)?.phase==='stopping'} aria-label={tr("停止当前工作")}
            onClick={()=>act(session.id,async()=>{
              await channel.change({type:'stop',projectKey,id:session.id,requestId:session.rounds.at(-1)!.id});
            },true)}><Square size={11}/>{stopping ? tr("正在停止") : queued(session.rounds.at(-1)) ? tr("取消排队") : tr("停止")}</Button>}
        </TitleSlot>
        <GroupBar key={groupOf(state,session.id)?.id ?? 'solo'} {...{session,state,channel,drafts,go,review,
          reviewers,onConsultDraft,onLeadDraft,onPreview:previewVersion,focus,dock,act,stoppingRound}} actionError={error}/>
        {session.followUpOf && !session.rounds.length && <div data-previous-work=""
          className="px-4 py-1.5 flex flex-wrap items-center gap-2 text-ink-secondary bg-hover">
          <span title={session.followUpOf.head}>{tr("从当前项目新开 · 上次版本 {0}", session.followUpOf.head.slice(0, 10))}</span>
          {sessions.some(s=>s.id===session.followUpOf?.sessionId) && <Button size="sm" variant="ghost"
            onClick={()=>go(session.followUpOf!.sessionId)}>{tr("查看上次工作")}</Button>}
        </div>}
        {session.forkedFrom && <div className="px-4 py-1.5 flex items-center gap-2 text-ink-secondary bg-hover">
          <span className="min-w-0 truncate" title={session.forkedFrom.head}>{tr("从摘要新开 · ")}{session.forkedFrom.candidateId} · {session.forkedFrom.head.slice(0,10)}</span>
          {sessions.some(s=>s.id===session.forkedFrom?.sessionId) && <Button size="sm" variant="ghost"
            onClick={()=>go(session.forkedFrom!.sessionId)}>{tr("查看原会话")}</Button>}
        </div>}
        <History session={session} review={review} rechecking={state.rechecking}
          draft={drafts.text(session)} update={text=>drafts.update(session.id,text)}
          onValidationDraft={channel.ready && !pending && !stopping ? async (round,text) => {
            const next = validationDraft(projectKey,session,round,channel.current.current,drafts.text,text);
            drafts.update(session.id,next);
            await drafts.flush(session.id);
            if (drafts.error(session.id)) throw Error(tr("原草稿尚未保存，请先重新保存。"));
          } : undefined}
          single={!groupOf(state,session.id)}
          consult={<CandidateReview key={session.id + ':' + session.candidateId} disabled={!!pending || !!state.busy || !channel.ready}
            {...{session,reviewers,channel,state,onConsultDraft}}/>}
          disabled={!!pending || !!state.busy || !channel.ready || !!session.blocked}
          recheck={(candidateId,head,exact)=>act(session.id,async()=>{
            await channel.change({type:exact?'revalidate':'recheck',projectKey,id:session.id,candidateId,head});
          })}/>
        <Composer followUp={followUp} go={go} headerStop={!!shell?.head} fork={fork} session={session} state={state} drafts={drafts} channel={channel} actions={{act,pending,stopping}}
          review={review} assist={onAssistance} onClearEvidence={onClearEvidence}
          evidence={evidence?.id===session.id && evidence.projectKey===projectKey ? evidence : undefined}/>
      </div> : <div className="overflow-auto min-h-0 flex-1">
        <div className="max-w-2xl mx-auto p-5">
          {selected && <p role="alert" className="text-warn mb-3">{tr("未找到指定会话，请刷新或选择已有会话。")}</p>}
          <h2 className="font-semibold text-base">{tr("找一位成员完成修改")}</h2>
          <p className="text-ink-secondary mt-1 mb-4 leading-relaxed">{tr("选择执行者后填写目标。新建会话不会调用模型，确认执行后才开始工作。")}</p>
          {state.busy && <p className="text-warn mb-3 break-all">{state.busy}</p>}
          <div className="divide-y divide-line">
            {state.members.map(member => {
              const running = sessions.find(s => s.member.id === member.id && active(s.rounds.at(-1)));
              return <Member key={member.id} member={member} running={running} disabled={!!pending || !channel.ready}
                open={go} create={() => create(member)}/>;
            })}
          </div>
          {!state.members.length && <p className="text-ink-secondary">{tr("暂无可执行修改的成员，请检查团队配置和授权。")}</p>}
        </div>
      </div>}
    </section>
    <div ref={setDock} data-group-dock="" className="peer empty:hidden w-[390px] min-h-0 shrink-0 border-l border-line bg-canvas"/>
    {shell?.onInspect && session && <DockedScene session={session} channel={channel} review={review} preview={previewVersion}/>}
    {session && opened && <WorkScene key={session.id} session={session} channel={channel} wide={!shell && wide}
      close={() => showScene(false)} review={review} preview={previewVersion}/>}

  </div>;
}

function Member({ member, running, disabled, open, create }: {
  member: WorkMember; running?:WorkSession; disabled:boolean; open:(id:string)=>void; create:()=>void;
}) {
  const mascot = shouldShowMascot(useMascotMode(),!!running);
  return <div className="flex items-center gap-2 py-2.5">
    <button className="text-left flex-1 min-w-0 flex items-center gap-2 rounded-lg py-1 cursor-pointer hover:bg-hover disabled:cursor-default"
      disabled={!running && (disabled || !!member.blocked)} onClick={() => running ? open(running.id) : create()}>
      {mascot ? <AgentSprite agent={member.id} size={38}/> : <AgentDot agent={member.id}/>}
      <span className="flex-1 min-w-0 break-all">
        <strong className="block text-[13px]">{member.label}</strong>
        <span className="block text-ink-secondary">{modelLabel(member)}</span>
        {member.note && <span className="block text-ink-secondary">{member.note}</span>}
        {member.blocked && <span className="block text-warn">{tr(member.blocked)}</span>}
        {running && <span className="block text-activity truncate">{tr("查看工作 · ")}{running.title}</span>}
      </span>
    </button>
    <Button variant="ghost" size="sm" className="shrink-0" disabled={!!member.blocked || disabled}
      aria-label={tr("选择 ") + member.label} onClick={create}>{tr("选择")}<ArrowRight size={13}/></Button>
  </div>;
}

function SessionHeader({session,disabled,rename,opened,toggle,files,currentMember}:{
  currentMember: boolean;
  files: React.ReactNode;
  session: WorkSession; disabled: boolean; rename:(title:string)=>void; opened: boolean; toggle:()=>void;
}) {
  const [editing, set] = useState(false);
  const [title, update] = useState('');
  const {member} = session;
  const shell=useWorkbench();
  return <div className={shell?'flex-1 flex items-center min-w-0 gap-1':'px-4 py-2.5 border-b border-line flex items-center gap-2 shrink-0'}>
    {shell ? <>
      <span className="shrink-0 text-ink-muted">{tr("工作")}</span>
      <button type="button" title={session.title} aria-label={tr("重命名工作会话")} disabled={disabled}
        className="group min-w-0 flex flex-1 items-center gap-1 text-[13px] font-medium cursor-pointer"
        onClick={()=>{update(session.title);set(true);}}>
        <span className="truncate">{session.title}</span><Pencil size={12} className="shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"/>
      </button>
      <WorkIdentity session={session} currentMember={currentMember}/>
    </> :
    <div className="flex-1 min-w-0">
      <h2 className="truncate text-sm font-semibold" title={session.title}>{session.title}</h2>
      <div className="flex items-center gap-1.5 mt-1 text-ink-secondary" title={[member.label,modelLabel(member),member.note].filter(Boolean).join(' · ')}>
        <AgentDot agent={member.id} size="xs"/><span className="truncate">{member.label} · {modelLabel(member)}</span>
      </div>
    </div>}
    {files}
    {!shell?.onInspect && <Button size="sm" variant="ghost" className="shrink-0" aria-expanded={opened} onClick={toggle}
      title={tr("查看工具、文件与活动")} aria-label={tr("工作现场")}>
      <PanelRight size={14}/>{!shell && tr("工作现场")}
    </Button>}
    {!shell && <Button size="sm" variant="ghost" aria-label={tr("重命名工作会话")} disabled={disabled}
      onClick={() => { update(session.title); set(true); }}><Pencil size={14}/></Button>}
    {editing && <Panel title={tr("重命名工作会话")} close={() => set(false)}>
      <input value={title} autoFocus aria-label={tr("工作会话名称")} maxLength={80} onChange={e => update(e.target.value)}
        className="rounded-lg p-2 bg-canvas border border-line"/>
      <div className="flex gap-2 justify-end">
        <Button onClick={() => set(false)}>{tr("取消")}</Button>
        <Button variant="primary" disabled={!title.trim() || disabled} onClick={() => { set(false); rename(title.trim()); }}>{tr("保存名称")}</Button>
      </div>
    </Panel>}
  </div>;
}

function History({session,review,disabled,recheck,rechecking,single,consult,draft,update,onValidationDraft}:{
  onValidationDraft?: (round: WorkRound,text: string) => Promise<void>;
  rechecking?: WorkState['rechecking'];
  session:WorkSession; review:(id:string)=>void; disabled:boolean; recheck:(id:string,head:string,exact?:boolean)=>void;
  single:boolean; consult:React.ReactNode; draft:string; update:(text:string)=>void;
}) {
  const shell=useWorkbench();
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const revealCheck = useRef<string|undefined>(undefined);
  const [limit, show] = useState(8);
  const {rounds} = session;
  const last = rounds.at(-1);
  const retry = last?.ended && ['failed','stopped','interrupted'].includes(last.phase);
  const fix = last?.ended && last.phase==='pending' && last.id===session.candidateId &&
    last.canReview && last.verification==='failed';
  const source = retry ? last!.prompt : fix ? repairBrief(last!, session.title) : '';
  const restored = appendRecovery(draft, source);
  function startCheck(exact = false) {
    if (!last?.head) return;
    revealCheck.current=exact ? undefined : last.id;
    follow.current = true;
    const node = scroll.current;
    if (node) node.scrollTop = node.scrollHeight;
    recheck(last.id, last.head, exact);
  }
  useLayoutEffect(() => {
    const node = scroll.current!;
    follow.current = true;
    node.scrollTop = node.scrollHeight;
  }, [last?.id]);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node || !last?.recheck) return;
    if (follow.current || revealCheck.current===last.id) {
      node.scrollTop=node.scrollHeight;
      // A recheck can change the height again when its progress card unmounts.
      const frame=requestAnimationFrame(()=>{
        if(revealCheck.current===last.id){
          node.scrollTop=node.scrollHeight;
          revealCheck.current=undefined;
        }
      });
      return ()=>cancelAnimationFrame(frame);
    }
  }, [last?.recheck?.at,last?.id]);
  useLayoutEffect(() => {
    const node = scroll.current!;
    const observer = new ResizeObserver(() => {
      if (follow.current && node.clientHeight && !node.querySelector('details[open]:not([data-check-comparison])'))
        node.scrollTop = node.scrollHeight;
    });
    observer.observe(node.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  const checks=last?.head && last.ended && session.candidateId===last.id && last.canReview && last.phase==='pending';
  const runningCheck=rechecking?.candidateId===last?.id && !!rechecking;
  const actions=<>
      {source && <div className="flex items-center gap-2 flex-wrap text-xs text-ink-secondary">
        <Button size="sm" disabled={disabled || !restored} onClick={()=>restored && update(restored)}>
          {retry ? (draft?tr("追加原指令到草稿"):tr("恢复原指令到草稿")) : tr("生成修复草稿")}
        </Button>
        <span>{!restored ? draft.trimEnd().endsWith(source.trim()) ? tr("已在草稿中") : tr("草稿过长，请先精简") :
          retry ? tr("请先核对上次改动。仅恢复文字，不自动执行。") : tr("保留现有草稿，附上首次失败摘要，不自动发送。")}</span>
      </div>}
      {last?.head && last.ended && session.candidateId===last.id && last.canReview && last.phase==='pending' &&
        <div className="text-xs text-ink-secondary space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {rechecking?.candidateId === last.id && rechecking.head === last.head
              ? <span className="flex flex-wrap items-center gap-2 text-activity break-all">
                  <RefreshCw size={12} className="motion-safe:animate-spin"/>
                  <span role="status">{tr("正在复验 · ")}{rechecking.stage}{tr(" · 不调用模型")}</span>
                  {rechecking.checkProgress ? <CheckActivity progress={rechecking.checkProgress}/> :
                    <ActivityClock started={rechecking.started} label={tr("复验已过")} />}
                </span>
              : <>
                  <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>startCheck()}>
                    <RefreshCw size={12}/>{tr(" 重新检查候选")}
                  </Button>
                  <span>{tr("重新检查在副本中逐项确认，不调用模型，不更改采纳条件。")}</span>
                </>}
          </div>

          {fix && single && !rechecking && (last.checkPlan ? <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={disabled} onClick={()=>startCheck(true)}>{tr("按原计划重新验收")}</Button>
            <span>{tr("本地重跑原检查，全部通过后另建待审阅记录。保留首次结果，不自动采纳。")}</span>
          </div> : <p>{tr("这份旧记录缺少原检查参数，只能补充复验或继续修改。")}</p>)}
        </div>}
  </>;
  return <div ref={scroll} onWheel={e=>{if(e.deltaY<0)revealCheck.current=undefined;}} onScroll={event => {
    const node = event.currentTarget;
    if (node.clientHeight) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
  }} className="overflow-auto flex-1 min-h-0 px-4 py-3">
    <div className="mx-auto max-w-3xl space-y-3">
      {!rounds.length && <div className="space-y-2 pt-3 text-ink-secondary leading-relaxed break-all">
        <h3 className="text-[14px] font-medium text-ink">{tr("由 ")}{session.member.label}{tr(" 执行")}</h3>
        {session.forkedFrom && <p>{tr("已生成接续草稿，尚未发送。请核对候选来源和草稿。")}</p>}
        <p>{tr("只交给这位成员。先在隔离环境修改并检查，审阅后再决定是否采纳。")}</p>
        {session.member.note && <p>{session.member.note}</p>}
      </div>}
      {rounds.length > limit && <Button size="sm" onClick={() => show(limit + 8)}>{tr("查看更早轮次")}</Button>}
      {rounds.slice(-limit).map((round,i) => {
        const references = round.referenceNames;
        return <Fragment key={round.id}>
        {!!references?.length && <p className="text-ink-secondary text-xs break-all select-text" data-round-references={round.id}>
          {tr("本轮所选素材")} · {references.join(' · ')}
        </p>}
        <RoundView round={round} member={agentMeta(session.member.id).shortName} engine={session.member.engine}
        history={rounds} onDraft={onValidationDraft && round.id===last?.id ? text=>onValidationDraft(round,text) : undefined}
        consult={checks && round.id===last?.id && !runningCheck ? consult : null}
        {...(shell?.onInspect && shell.dir ? {onInspect:(tab:NonNullable<WorkbenchTarget['tab']>)=>
          shell.onInspect?.({...workTarget(shell.dir!,session,round),tab})} : {})}
        index={Math.max(0, rounds.length-limit)+i+1} current={last?.id === round.id} candidate={session.candidateId === round.id} review={review}/>
        </Fragment>;
      })}
      {last && (source || checks) && <RoundActions sessionId={session.id} runId={last.id} head={last.head}>
        {shell && !runningCheck ? <details key={last.id} className="rounded-xl border border-line px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">{tr("检查选项")}{fix?tr(" · 可生成修复草稿"):retry?tr(" · 可恢复指令"):''}</summary>
          <div className="space-y-2 mt-2">{actions}</div>
        </details> : actions}
      </RoundActions>}
      {last && checks && <WorkDraftAction member={session.member.label} sessionId={session.id} runId={last.id} head={last.head}
        draft={draft} update={update} disabled={disabled || runningCheck || !!session.blocked}/>}
      {last && checks && <RecheckResults round={last}/>}

    </div>
  </div>;
}
