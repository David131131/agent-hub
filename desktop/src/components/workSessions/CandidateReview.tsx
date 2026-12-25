import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import type { WorkSession, WorkSessionProps, WorkState } from '../../shared/workSessions';
import type { ConsultationMember } from '../../shared/consultations';
import { Button } from '../ui/Button';
import { GroupSurface, field, hint } from './GroupSurface';
import { PatchExcerpt } from './PatchExcerpt';
import { useGroupAction } from './useGroupAction';
import type { Channel } from './useWorkState';
import { eligibleForReview, reviewText, reviewIssue, safeReviewFile } from './recovery';

type Props = Pick<WorkSessionProps, 'onConsultDraft'> & {
  session: WorkSession; reviewers?: ConsultationMember[]; channel: Channel; state: WorkState; disabled: boolean;
};

export function CandidateReview({session, reviewers=[], channel, state, disabled, onConsultDraft}: Props) {
  const [open, toggle] = useState(false);
  const [chosen, choose] = useState('');
  const [excerpt, edit] = useState('');
  const [question, ask] = useState('');
  const [overflow, warn] = useState(false);
  const [preview, show] = useState('');
  const {pending, error, alive, run} = useGroupAction();
  const round = session.rounds.at(-1);
  const others = reviewers.filter(m => m.id !== session.member.id);
  const read = channel.patch;
  if (!round || !eligibleForReview(session, round) || !read || !onConsultDraft || !others.length) return null;
  const files = round.files.filter(safeReviewFile);
  const key = (m: ConsultationMember) => m.id + ':' + m.fingerprint;
  const recipient = others.find(m => key(m) === chosen);
  const text = reviewText(round, question, excerpt);
  const warning = reviewIssue(text);
  const blocked = disabled || pending || !recipient || !!recipient.blocked || !excerpt.trim() ||
    !!warning || overflow || (!!preview && preview !== text);
  const close = () => {
    if (pending) return;
    toggle(false); choose(''); edit(''); ask(''); show(''); warn(false);
  };
  const pin = async () => {
    const fresh = await channel.change({type:'pinReview',projectKey:state.projectKey,id:session.id,
      candidateId:round.id,head:round.head!});
    for (const snapshot of [fresh, channel.current.current]) {
      const current = snapshot?.sessions.find(s => s.id === session.id);
      if (!alive.current || !snapshot || snapshot.busy || snapshot.projectKey !== state.projectKey ||
          !current || current.member.id !== session.member.id || current.member.fingerprint !== session.member.fingerprint ||
          !eligibleForReview(current,round)) throw Error(tr("候选或项目已变化，请重新选择。"));
    }
  };
  const confirm = async () => {
    if (blocked || !recipient || !preview) return;
    await pin();
    if (alive.current) await onConsultDraft(recipient.id, preview, recipient.fingerprint, state.projectKey, {
      projectKey: state.projectKey, sessionId: session.id, member: session.member.id,
      fingerprint: session.member.fingerprint, candidateId: round.id, head: round.head!,
    });
  };
  return <>
    <Button size="sm" variant="ghost" disabled={disabled || !files.length} onClick={()=>toggle(true)}>
      {tr("请其他成员复核")}
    </Button>
    {open && <GroupSurface title={tr("只读复核")} close={close} error={error} footer={<>
      <Button variant="ghost" disabled={pending} onClick={()=>preview?show(''):close()}>{preview?tr("返回编辑"):tr("取消")}</Button>
      <span className="flex-1"/>
      <Button variant="primary" disabled={blocked} onClick={()=>preview ? void run(confirm,close) : show(text)}>
        {preview?tr("创建独立咨询草稿"):tr("预览复核材料")}
      </Button>
    </>}>
      <p className={hint}>{tr("候选 ")}{round.head?.slice(0,10)}{tr(" · 只把确认的文字放进新讨论，需手动发送。可选取回复带回原工作草稿。请先移除凭证和私人信息。")}</p>
      {preview ? <>
        <h3 className="font-semibold">{tr("给 ")}{recipient?.name ?? tr("不可用成员")} · {recipient?.model || tr("默认模型")}</h3>
        <pre className="whitespace-pre-wrap break-all select-text text-xs bg-surface rounded-lg p-3">{preview}</pre>
        {(!recipient || recipient.blocked || preview !== text) && <p role="alert" className="text-warn">{tr("成员或材料有变化，请返回核对。")}</p>}
      </> : <>
        <select aria-label={tr("选择复核成员")} className={field} value={chosen} onChange={e=>choose(e.target.value)}>
          <option value="">{tr("选择一名其他成员")}</option>
          {others.map(m=><option key={key(m)} value={key(m)} disabled={!!m.blocked}>
            {m.name} · {m.blocked || m.model || m.engine}
          </option>)}
        </select>
        <label className="block">{tr("关注问题（可选）")}
          <textarea className={field} aria-label={tr("关注问题")} rows={2} value={question} maxLength={1600} onChange={e=>ask(e.target.value)}/>
        </label>
        <PatchExcerpt runId={round.id} files={files} read={async(id,name)=>{
          await pin();
          return read(id,name);
        }} insert={part=>{
          const next = [excerpt,part].filter(Boolean).join('\n\n');
          if (next.length > 8000) { warn(true); return; }
          warn(false); edit(next);
        }}/>
        <label className="block">{tr("复核选段")}
          <textarea aria-label={tr("复核选段")} rows={6} className={field+' font-mono text-xs'} value={excerpt}
            placeholder={tr("从上方选择差异，或粘贴需要复核的部分")} onChange={e=>{warn(false);edit(e.target.value);}} maxLength={8001}/>
        </label>
        <p className={hint}>{tr("含版本和检查统计共 ")}{text.length}{tr(" / 8000 字。不自动附加原始日志、其他对话或附件。")}</p>
        {(overflow || warning) && <p role="alert" className="text-warn">{overflow?tr("选段过长，未加入。请重新选取较短片段。"):warning}</p>}
      </>}
    </GroupSurface>}
  </>;
}
