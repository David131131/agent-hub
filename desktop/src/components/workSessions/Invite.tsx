import { useState } from 'react';
import type { WorkSession, WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { modelLabel, currentCandidate, verificationName } from './model';
import { byId, stamp, sessionName, unavailable, versions, versionText } from './groups';
import { GroupSurface, field, section, hint } from './GroupSurface';
import { useGroupAction } from './useGroupAction';
import type { GroupProps } from './GroupBar';

export function Invite({session,state,channel,onLeadDraft,close}: GroupProps & {close:()=>void}) {
  const {pending,run,alive,error} = useGroupAction();
  const [newSession, chooseNew] = useState(false);
  const [selection, select] = useState('');
  const [one, taskA] = useState('');
  const [two, taskB] = useState('');
  const [wait, defer] = useState(false);
  const [ownerKey] = useState(() => stamp(session));
  const peer = !newSession && state.sessions.find(s=>stamp(s) === selection);
  const member = newSession ? state.members.find(m=>m.fingerprint === selection) : undefined;
  const candidate = currentCandidate(session);
  const empty = !!member || (!!peer && !peer.candidateId && !peer.rounds.length);
  const afterFirst = empty && wait;
  const invalid = ownerKey !== stamp(session) ? '起点已变化，请重新邀请。' : unavailable(state,session) ||
    (peer ? unavailable(state,peer) : member ? member.blocked : '请选择另一会话或创建新会话。');
  const ready = !invalid && !!one.trim() && !!two.trim() && !pending && channel.ready;
  const intro = '请拟定两位成员的工作分配和依赖关系，只提供建议。';
  const lead = [intro, '成员 A · ' + sessionName(session), one.trim(), peer ? '成员 B · ' + sessionName(peer) :
    member ? '成员 B · ' + member.label : '',two.trim()].filter(Boolean).join('\n');

  async function invite() {
    if (!ready) return;
    let second = peer || undefined;
    if (member) {
      const result = await channel.change({type:'create',projectKey:state.projectKey,member:member.id,fingerprint:member.fingerprint});
      if (!alive.current) return;
      second = result.sessions[0];
      if (!second || second.member.id !== member.id || second.member.fingerprint !== member.fingerprint ||
        state.sessions.some(s=>s.id===second?.id)) throw Error('新会话未确认，请重新选择。');
      chooseNew(false);
      select(stamp(second));
    }
    const now = channel.current.current;
    if (!now || !second || now.projectKey!==state.projectKey || now.groups?.length ||
      !matches(now,session) || !matches(now,second)) throw Error('会话或工作版本已变化，请重新核对。');
    await channel.change({type:'invite',projectKey:now.projectKey,id:session.id,peerId:second.id,
      tasks:[one.trim(),two.trim()],afterFirst,versions:versions(now,[session.id,second.id])});
  }

  return <GroupSurface title="邀请协作" close={close} error={error} footer={<>
    <span className="flex-1 text-xs text-ink-secondary">只保存分工，不派发任务</span>
    <Button onClick={close}>取消</Button>
    <Button variant="primary" disabled={!ready} onClick={()=>void run(invite,close)}>确认组队</Button>
  </>}>
    <div className={section}>
      <h3 className="font-medium">A　{sessionName(session)}</h3>
      <p className={hint}>{modelLabel(session.member)} · {versionText(session)}</p>
      {candidate && <p className={hint}>起点 {candidate.from?.slice(0,10) || '未记录'} · {candidate.files.length} 个未采纳文件 ·
        {candidate.verification ? verificationName[candidate.verification] : '检查未记录'}</p>}
      <textarea className={field} rows={2} maxLength={2000} aria-label="A 的任务" placeholder="由当前会话负责什么？" value={one} onChange={e=>taskA(e.target.value)}/>
    </div>
    <div className={section}>
      <div className="flex gap-2 items-center"><h3 className="font-medium flex-1">B　协作成员</h3>
        {[false,true].map(mode=><Button key={String(mode)} variant={mode===newSession?'secondary':'ghost'} size="sm"
          disabled={pending} aria-pressed={mode===newSession} onClick={()=>{chooseNew(mode);select('');defer(false);}}>
          {mode?'新建会话':'已有会话'}
        </Button>)}
      </div>
      <select className={field} aria-label="协作成员" disabled={pending} value={selection} onChange={e=>{select(e.target.value);defer(false);}}>
        <option value="">请选择{newSession?'执行者':'项目会话'}</option>
        {newSession ? state.members.map(m=><option key={m.id} value={m.fingerprint} disabled={!!m.blocked}>
          {m.label} · {m.blocked || modelLabel(m)}
        </option>) : state.sessions.filter(s=>s.id!==session.id).map(s=><option key={s.id} value={stamp(s)} disabled={!!unavailable(state,s)}>
          {sessionName(s)} · {unavailable(state,s) || versionText(s)} · {s.id.slice(0,8)}
        </option>)}
      </select>
      {(peer || member) && <p className={hint}>{modelLabel(peer ? peer.member : member!)}
        {peer && ' · ' + versionText(peer)}</p>}
      <textarea className={field} rows={2} maxLength={2000} aria-label="B 的任务" placeholder="由协作成员负责什么？" value={two} onChange={e=>taskB(e.target.value)}/>
      {empty && <label className="flex gap-2 items-center text-xs"><input type="checkbox" checked={wait} onChange={e=>defer(e.target.checked)}/>
        等 A 产出下一份候选后再开始 B</label>}
      <p className={hint}>{peer && peer.candidateId ? '保留 B 的候选，组合时再核对版本与冲突。'
        : afterFirst ? 'B 等待新的起点，不会自动执行。' : empty && session.candidateId ? 'B 从 A 当前候选独立修改。' :
        '每位成员使用自己的工作目录，开始前分别确认权限。'}</p>
    </div>
    {invalid && <p className="text-warn text-xs">{invalid}</p>}
    {onLeadDraft && <details>
      <summary className="cursor-pointer text-ink-secondary">请 Lead 拟分工</summary>
      <p className="my-2 whitespace-pre-wrap text-xs leading-relaxed">{lead}</p>
      <Button size="sm" disabled={pending} onClick={()=>void run(async()=>{await onLeadDraft(lead);},close)}>仅追加到 Lead 草稿</Button>
    </details>}
  </GroupSurface>;
}

function matches(state:WorkState, expected:WorkSession) {
  const s = byId(state, expected.id);
  return s && stamp(s) === stamp(expected) && !unavailable(state,s);
}
