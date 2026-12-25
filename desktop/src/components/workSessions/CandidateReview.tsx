import { tr } from '../../i18n/index.js';
import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkRound, WorkSession, WorkSessionProps, WorkState } from '../../shared/workSessions';
import type { ConsultationMember } from '../../shared/consultations';
import { Button } from '../ui/Button';
import { GroupSurface, field, hint } from './GroupSurface';
import { PatchExcerpt } from './PatchExcerpt';
import { useGroupAction } from './useGroupAction';
import type { Channel } from './useWorkState';
import { eligibleForReview, reviewIssue, safeReviewFile } from './recovery';
import { availableMaterials, patchMaterials, handoffText, type PatchMode, type SelectedMaterial } from './handoff';
import { ReviewMaterials } from './ReviewMaterials';

type Props = Pick<WorkSessionProps, 'onConsultDraft'> & {
  session: WorkSession; reviewers?: ConsultationMember[]; channel: Channel; state: WorkState; disabled: boolean;
};

const key = (m: ConsultationMember) => m.id + ':' + m.fingerprint;

export function CandidateReview(props: Props) {
  const {session, reviewers=[], state, disabled, onConsultDraft} = props;
  const [origin, open] = useState<{session: WorkSession; projectKey: string; round: WorkRound}>();
  const round = session.rounds.at(-1);
  const others = reviewers.filter(m => m.id !== session.member.id);
  if (!onConsultDraft || (!origin && (!round || !eligibleForReview(session,round) || !others.length))) return null;
  return <>
    <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>{
      if (round) open({session, projectKey:state.projectKey, round});
    }}>{tr("请其他成员复核")}</Button>
    {origin && <ReviewForm {...origin} channel={props.channel} disabled={disabled} state={state} others={others} create={onConsultDraft} close={()=>open(undefined)}/>}
  </>;
}

function ReviewForm({session, projectKey, round, others, channel, state, disabled, create, close}:
  Pick<Props,'session' | 'state' | 'channel' | 'disabled'> & {
  projectKey: string; round: WorkRound; others: ConsultationMember[];
  create: NonNullable<Props['onConsultDraft']>; close: () => void;
}) {
  const [chosen, choose] = useState('');
  const [excerpt, edit] = useState('');
  const [question, ask] = useState('');
  const [overflow, warn] = useState(false);
  const [preview, show] = useState('');
  const [available] = useState(()=>availableMaterials(session, round));
  const [files] = useState(()=>round.files.filter(safeReviewFile));
  const [parts, change] = useState<SelectedMaterial[]>([]);
  const [mode, setMode] = useState<PatchMode>('context');
  const [waiting, wait] = useState('');
  const {pending, error, alive, run} = useGroupAction();
  function switchMode(next: PatchMode) {
    if (next === mode || pending) return;
    setMode(next);
    change(previous => previous.map(({alternate, ...current}) =>
      alternate ? {...alternate, alternate:current} : current));
  }
  const recipient = others.find(m => key(m) === chosen);
  const read = channel.patch;
  const text = handoffText(round, question, excerpt, parts);
  const warning = reviewIssue(text);
  const empty = !excerpt.trim() && !parts.some(p => !p.issue && p.text.trim());
  const stale = (snapshot?: WorkState) => {
    const current = snapshot?.sessions.find(s => s.id === session.id);
    const member = snapshot?.members.find(m => m.id === session.member.id);
    return !snapshot || snapshot.projectKey !== projectKey || snapshot.groups?.some(g=>g.ids.includes(session.id)) ||
      !current || current.member.id !== session.member.id || current.member.fingerprint !== session.member.fingerprint ||
      !member || !!member.blocked || member.fingerprint !== session.member.fingerprint || !eligibleForReview(current,round);
  };
  const mismatch = stale(state) || (!!chosen && (!recipient || !!recipient.blocked)) || (!!preview && preview !== text);
  const blocked = disabled || pending || mismatch || !recipient || empty || !!warning || overflow;
  const latest = useRef({recipient, disabled, mismatch});
  useLayoutEffect(()=>{ latest.current = {recipient, disabled, mismatch}; });
  function guard(snapshot?: WorkState) {
    if (!alive.current || latest.current.disabled || latest.current.mismatch || snapshot?.busy || stale(snapshot))
      throw Error(tr("候选或项目已变化，请重新选择。"));
  }
  async function pin() {
    guard(channel.current.current);
    const fresh = await channel.change({type:'pinReview',projectKey,id:session.id,candidateId:round.id,head:round.head!});
    guard(fresh);
    guard(channel.current.current);
  }
  async function patch(id: string, name: string) {
    if (!read || id !== round.id || !files.includes(name)) throw Error(tr("候选或项目已变化，请重新选择。"));
    await pin();
    const result = await read(id,name);
    guard(channel.current.current);
    return result;
  }
  function load(name: string) {
    void run(async () => {
      wait(name);
      try {
        const variants = patchMaterials(name, await patch(round.id,name));
        const material = variants[mode];
        if (material.issue) throw Error(material.issue);
        const alternate = variants[mode === 'context' ? 'changes' : 'context'];
        change(prev => [...prev, {...material, alternate}]);
      } finally {
        if (alive.current) wait('');
      }
    });
  }
  async function confirm() {
    if (blocked || !recipient || !preview) return;
    await pin();
    if (!latest.current.recipient || key(latest.current.recipient) !== chosen || latest.current.recipient.blocked)
      throw Error(tr("成员或材料有变化，请返回核对。"));
    await create(recipient.id, preview, recipient.fingerprint, projectKey, {
      projectKey, sessionId: session.id, member: session.member.id,
      fingerprint: session.member.fingerprint, candidateId: round.id, head: round.head!,
    });
  }
  // An in-flight local read may be abandoned. Prevent a native Escape dismissal
  // while the host is already committing the explicitly requested draft.
  function dismiss(event?: { preventDefault(): void }) {
    if (pending && !waiting) event?.preventDefault();
    else close();
  }
  const notice = mismatch ? tr("成员或材料有变化，请返回核对。") :
    overflow ? tr("选段过长，未加入。请重新选取较短片段。") : warning;
  return <GroupSurface title={tr("只读复核")} close={dismiss} error={notice || error} footer={<>
    <Button variant="ghost" disabled={pending && !waiting} onClick={()=>preview?show(''):dismiss()}>{preview?tr("返回编辑"):tr("取消")}</Button>
    <span className="flex-1 text-right text-xs text-ink-secondary tabular-nums">{tr("{0} / 8000 字", text.length)}</span>
    <Button variant="primary" disabled={!!blocked} onClick={()=>preview ? void run(confirm,close) : show(text)}>
      {preview?tr("创建独立咨询草稿"):tr("预览复核材料")}
    </Button>
  </>}>
    <p className={hint}>{tr("候选 ")}{round.head?.slice(0,10)}{tr(" · 只把确认的文字放进新讨论，需手动发送。可选取回复带回原工作草稿。请先移除凭证和私人信息。")}</p>
    {preview ? <>
      <h3 className="font-semibold">{tr("给 ")}{recipient?.name ?? tr("不可用成员")} · {recipient?.model || tr("默认模型")}</h3>
      <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] select-text text-xs bg-surface rounded-lg p-3">{preview}</pre>
    </> : <>
      <select aria-label={tr("选择复核成员")} disabled={pending} className={field} value={chosen} onChange={e=>choose(e.target.value)}>
        <option value="">{tr("选择一名其他成员")}</option>
        {others.map(m=><option key={key(m)} value={key(m)} disabled={!!m.blocked}>
          {m.name} · {m.blocked || m.model || m.engine}
        </option>)}
      </select>
      <ReviewMaterials available={available} files={read ? files : []} selected={parts}
        mode={mode} selectMode={switchMode} waiting={waiting} disabled={pending || mismatch} change={change} load={load}/>
      <label className="block">{tr("关注问题（可选）")}
        <textarea className={field} aria-label={tr("关注问题")} rows={2} value={question} maxLength={1600} onChange={e=>ask(e.target.value)}/>
      </label>
      {read && !!files.length && <PatchExcerpt runId={round.id} files={files} read={patch} insert={part=>{
        const next = [excerpt,part].filter(Boolean).join('\n\n');
        if (next.length > 8000) { warn(true); return; }
        warn(false); edit(next);
      }}/>}
      <label className="block">{tr("复核选段")}
        <textarea aria-label={tr("复核选段")} rows={3} className={field+' font-mono text-xs'} value={excerpt}
          placeholder={tr("从上方选择差异，或粘贴需要复核的部分")} onChange={e=>{warn(false);edit(e.target.value);}} maxLength={8001}/>
      </label>
    </>}
  </GroupSurface>;
}
