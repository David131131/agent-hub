import { useLayoutEffect, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import type { ConsultationMember } from '../../shared/consultations';
import type { WorkGroup, WorkSession, WorkSessionProps, WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import type { Drafts } from './useWorkDrafts';
import type { Channel } from './useWorkState';
import { badge, byId, groupOf, otherId, unavailable } from './groups';
import { Phase } from './RoundView';
import { Invite } from './Invite';
import { GroupPanel } from './GroupPanel';
import { Transfer, type Mode } from './Transfer';

export type GroupProps = Pick<WorkSessionProps,'onConsultDraft'|'onLeadDraft'|'onPreview'|'focus'> & {
  session: WorkSession; state: WorkState; drafts: Drafts; channel: Channel; reviewers?: ConsultationMember[];
  go:(id:string)=>void; review:(id:string)=>void;
};
export type PairProps = GroupProps & {group:WorkGroup; peer:WorkSession; close:()=>void};

export function GroupBar(props:GroupProps) {
  const {session,state,channel,go,focus} = props;
  const group = groupOf(state,session.id);
  const [dialog,open] = useState<Mode|'invite'|'team'>();
  useLayoutEffect(()=>{
    if (group && focus?.id && [group.id,group.combination?.id].includes(focus.id)) open('team');
  },[focus?.id,focus?.nonce]);
  const close = () => open(undefined);
  if (!group) {
    const current = state.groups?.[0];
    const reason = unavailable(state,session);
    return <div className="px-4 pt-2 flex items-center gap-2 shrink-0">
      {current ? <Button size="sm" onClick={()=>go(current.ids[0])}><Users size={13}/>查看项目协作</Button> :
        <Button size="sm" disabled={!channel.ready || !!reason} title={reason} onClick={()=>open('invite')}>
          <UserPlus size={14}/>邀请协作
        </Button>}
      {dialog==='invite' && !current && <Invite {...props} close={close}/>}
    </div>;
  }
  const peer = byId(state,otherId(group,session.id));
  if (!peer) return <p className="text-warn text-xs px-4 py-2">缺少同组会话，请刷新后核对。</p>;
  const pair = {...props,peer,group,close};
  const offer = group.transfer && !group.transfer.accepted && group.transfer.from!==session.id;
  return <div className="shrink-0 flex items-center px-3 py-1.5 gap-2 border-b border-line bg-surface">
    <span className="text-ink-secondary shrink-0">{badge(group,session.id)} · 当前</span>
    <button className="flex items-center gap-1.5 min-w-0 flex-1 rounded-md py-1 px-2 hover:bg-hover cursor-pointer"
      onClick={()=>go(peer.id)} title={peer.member.label+' · '+peer.title}>
      <span className="truncate">{badge(group,peer.id)} · {peer.member.label} · {peer.title}</span>
      <Phase round={peer.rounds.at(-1)}/>
    </button>
    <Button size="sm" className="shrink-0" onClick={()=>open('team')}>
      <Users size={13}/>{offer?'待接手':'协作详情'}
    </Button>
    {dialog==='team' && <GroupPanel {...pair} edit={open}/>}
    {dialog && dialog!=='invite' && dialog!=='team' && <Transfer {...pair} mode={dialog} close={()=>open('team')}/>}
  </div>;
}
