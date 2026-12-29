import { tr } from '../../i18n/index.js';
import { useLayoutEffect, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import type { ConsultationMember } from '../../shared/consultations';
import type { WorkGroup, WorkSession, WorkSessionProps, WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import type { Actions } from './Composer';
import type { Drafts } from './useWorkDrafts';
import type { Channel } from './useWorkState';
import { badge, byId, groupOf, otherId, unavailable } from './groups';
import { Phase } from './RoundView';
import { closedCandidate } from './model';
import { Invite } from './Invite';
import { useGroupAction } from './useGroupAction';
import { GroupSurface } from './GroupSurface';
import { GroupPanel } from './GroupPanel';
import { Transfer, type Mode } from './Transfer';

export type GroupProps = Pick<WorkSessionProps,'onConsultDraft'|'onLeadDraft'|'onPreview'|'focus'> & {
  session: WorkSession; state: WorkState; drafts: Drafts; channel: Channel; reviewers?: ConsultationMember[];
  actionError:string; dock:HTMLDivElement|null; act:Actions['act']; stoppingRound:(s:WorkSession)=>boolean;
  go:(id:string)=>void; review:(id:string)=>void;
};
export type PairProps = GroupProps & {group:WorkGroup; peer:WorkSession; close:()=>void};

export function GroupBar(props:GroupProps) {
  const {session,state,channel,go,focus} = props;
  const group = groupOf(state,session.id);
  const [receipt,received] = useState('');
  const [dialog,open] = useState<Mode|'invite'|'team'>();
  useLayoutEffect(()=>{
    if (group && focus?.id && [group.id,group.combination?.id].includes(focus.id)) open('team');
  },[focus?.id,focus?.nonce]);
  const close = () => { open(undefined); received(''); };
  if (!group) {
    const current = state.groups?.[0]?.ids.find(id=>byId(state,id));
    if (!current && closedCandidate(session)) return null;
    const reason = unavailable(state,session);
    return <div className="px-4 pt-2 flex items-center gap-2 shrink-0">
      {current ? <Button size="sm" onClick={()=>go(current)}><Users size={13}/>{tr("查看项目协作")}</Button> :
        <Button size="sm" disabled={!channel.ready || !!reason} title={reason} onClick={()=>open('invite')}>
          <UserPlus size={14}/>{tr("邀请协作")}
        </Button>}
      {dialog==='invite' && !current && <Invite {...props} close={close}/>}
    </div>;
  }
  const peer = byId(state,otherId(group,session.id));
  if (!peer) return <IncompleteGroup group={group} state={state} session={session} channel={channel}/>;
  const pair = {...props,peer,group,close};
  const offer = group.transfer && !group.transfer.accepted && group.transfer.from!==session.id;
  return <div className="shrink-0 flex items-center px-3 py-1.5 gap-2 border-b border-line bg-surface">
    <span className="text-ink-secondary shrink-0">{badge(group,session.id)}{tr(" · 当前")}</span>
    <button className="flex items-center gap-1.5 min-w-0 flex-1 rounded-md py-1 px-2 hover:bg-hover cursor-pointer"
      onClick={()=>go(peer.id)} title={peer.member.label+' · '+peer.title}>
      <span className="truncate">{badge(group,peer.id)} · {peer.member.label} · {peer.title}</span>
      <Phase round={peer.rounds.at(-1)}/>
    </button>
    <Button size="sm" className="shrink-0" onClick={()=>open('team')}>
      <Users size={13}/>{offer?tr("待接手"):tr("协作详情")}
    </Button>
    {dialog==='team' && <GroupPanel {...pair} receipt={receipt} edit={mode=>{received('');open(mode);}}/>}
    {dialog && dialog!=='invite' && dialog!=='team' && <Transfer {...pair} mode={dialog} received={received} close={()=>open('team')}/>}
  </div>;
}

function IncompleteGroup({group,state,session,channel}: Pick<PairProps,'group'|'state'|'session'|'channel'>) {
  const [confirm,ask] = useState(false);
  const {error,run,pending} = useGroupAction();
  return <div className="text-warn text-xs px-4 pt-2">
    {tr("缺少同组会话，请刷新后核对。")}
    <Button size="sm" disabled={!channel.ready} onClick={()=>ask(true)}>{tr("解散协作")}</Button>
    {confirm && <GroupSurface title={tr("解散协作")} close={()=>ask(false)} error={error} footer={<>
      <Button className="ml-auto" onClick={()=>ask(false)}>{tr("取消")}</Button>
      <Button variant="danger" disabled={pending || !channel.ready} onClick={()=>void run(async()=>{
        const [a,b] = group.ids;
        await channel.change({type:'disband',projectKey:state.projectKey,id:session.id,groupId:group.id,
          versions:[byId(state,a)?.candidateId ?? null,byId(state,b)?.candidateId ?? null]});
      },()=>ask(false))}>{tr("确认解散")}</Button>
    </>}>
      <p>{tr("当前协作组缺少一位成员。解除协作关系后保留现有工作会话。")}</p>
    </GroupSurface>}
  </div>;
}
