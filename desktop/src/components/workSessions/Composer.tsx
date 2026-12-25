import { tr } from '../../i18n/index.js';
import { RepeatNotice } from './RepeatNotice';
import { ForkSession } from './ForkSession';
import type { forkRequest } from './model';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, CircleHelp, Square } from 'lucide-react';
import type { WorkSession, WorkState } from '../../shared/workSessions';
import { guidanceProblem, liveRound, maxEntries, maxGuidance, receipts, steerCommand, supportsLive } from './guidance';
import { EvidenceChip } from './EvidenceChip';
import { groupOf, evidenceIssue, readEvidence, type Evidence } from './groups';
import { Button } from '../ui/Button';
import { active, blockReason, currentCandidate, maxPrompt, runCommand, sameTarget } from './model';
import type { Channel } from './useWorkState';
import type { Drafts } from './useWorkDrafts';

export type Actions = {
  act: (id:string, operation:()=>Promise<void>, stop?:boolean) => void;
  pending: string; stopping: boolean;
};

export function Composer({ headerStop, fork, session, state, channel, drafts, actions, review, assist, evidence, onClearEvidence }: {
  headerStop?: boolean;
  fork:(command:NonNullable<ReturnType<typeof forkRequest>>)=>void;
  session: WorkSession; state: WorkState; channel: Channel; drafts: Drafts; actions: Actions;
  evidence?:Evidence; onClearEvidence?:(file:File)=>void;
  review:(id:string)=>void; assist:(requestId?:string)=>void;
}) {
  const { id, candidateId } = session;
  const last = session.rounds.at(-1);
  const group = groupOf(state, id);
  const candidate = currentCandidate(session);
  const working = active(last);
  const reason = !working && blockReason(state,session);
  const text = drafts.text(session);
  const error = drafts.error(id);
  const locked = actions.pending === id;
  const target = useRef(false);
  const [optIn, requestLive] = useState(false);
  const [notice, notify] = useState('');
  const interruption = useRef(0);
  const available = supportsLive(state, session);
  const steering = available && liveRound(last);
  const remaining = maxEntries - (last?.guidance?.length ?? 0);
  const problem = last && steering ? guidanceProblem(last, text) : undefined;
  const canSend = steering && !problem && !actions.stopping && !locked && channel.ready && !evidence;
  useLayoutEffect(() => {
    requestLive(false);
    notify('');
    ++interruption.current;
  }, [last?.id, available]);
  useLayoutEffect(() => {
    if (actions.stopping || !channel.ready || !steering) ++interruption.current;
  }, [actions.stopping, channel.ready, steering]);
  const latest = useRef(evidence);
  useLayoutEffect(()=>{ latest.current = evidence; },[evidence]);
  const issue = evidence && (evidenceIssue(state,session,evidence) || (!onClearEvidence ? tr("请重新打开项目以核对截图。") : undefined));
  useLayoutEffect(() => {
    target.current = true;
    return () => { target.current = false; };
  }, []);

  const allowed = !issue && !working && !reason && channel.ready && !actions.pending &&
    !!text.trim() && text.length <= maxPrompt;
  function run() {
    if (!allowed) return;
    actions.act(id, async () => {
      await drafts.flush(id);
      if (!target.current) return;
      if (drafts.error(id)) throw Error(tr("草稿尚未保存，请先重新保存。"));
      const attachment = evidence ? await readEvidence(evidence) : undefined;
      if (!target.current) return;
      if (latest.current?.file!==evidence?.file || latest.current?.runId!==evidence?.runId || latest.current?.head!==evidence?.head) {
        throw Error(tr("本轮截图已变化，请重新确认。"));
      }
      const snapshot = channel.current.current;
      const current = snapshot?.sessions.find(s => s.id === id);
      if (!snapshot || snapshot.projectKey !== state.projectKey || !current || !sameTarget(session,current) || groupOf(snapshot,id)?.id !== group?.id) {
        throw Error(tr("成员或工作版本已变化，请核对后再确认。"));
      }
      if (evidence) {
        const problem = evidenceIssue(snapshot,current,evidence);
        if (problem) throw Error(problem);
      }
      if (optIn && !supportsLive(snapshot, current)) throw Error(tr("实时补充能力已变化，请重新核对成员。"));
      const result = await channel.change({...runCommand(snapshot, current, text), ...(optIn ? { liveInput: true } : {}),...(attachment ? { evidence:attachment } : {})});
      const accepted = result.sessions.find(s=>s.id===id)?.rounds.at(-1);
      if (evidence && accepted && accepted.id!==last?.id) onClearEvidence?.(evidence.file);
    });
  }

  function steer() {
    if (!canSend || !last) return;
    const ticket = interruption.current;
    const guidanceId = crypto.randomUUID();
    notify('');
    actions.act(id, async () => {
      await drafts.flush(id);
      if (!target.current || interruption.current !== ticket || latest.current) return;
      if (drafts.error(id)) throw Error(tr("草稿尚未保存，未发送补充。"));
      const snapshot = channel.current.current;
      if (!snapshot) throw Error(tr("请重新连接后核对本轮。"));
      const command = steerCommand(snapshot, session, state.projectKey, text, guidanceId);
      try {
        const result = await channel.change(command);
        if (!target.current) return;
        const receipt = result.sessions.find(s => s.id === id)?.rounds.find(r => r.id === last.id)
          ?.guidance?.find(item => item.id === guidanceId);
        if (!receipt) notify(tr("没有收到本次回执，请核对本轮记录，不会自动重发。"));
      } catch (e) {
        if (target.current) notify(tr("请核对送达记录，不会自动重发。"));
        throw e;
      }
    });
  }

  const source = candidate?.head || candidateId;
  const closed = !!candidate && ['published','reverted','discarded'].includes(candidate.phase);
  const inherited = group && group.ids[1] === id && !candidateId && !session.rounds.length && !group.starting[1] && group.starting[0];
  return <footer className="shrink-0 px-3 pb-3 pt-1 max-h-[53%] overflow-auto">
    <div className="max-w-3xl mx-auto space-y-1.5">
      {inherited && !group?.afterFirst && <p className="text-ink-secondary px-1 truncate" title={inherited}>{tr("从 A 的受邀版本继续 · ")}{inherited.slice(0,10)}</p>}
      {candidateId && !closed && <div className="px-1 flex items-center gap-2 text-ink-secondary">
        <span className="truncate" title={source}>
          {working ? tr("保留上一版") : tr("在这份副本上继续")}
          {!working && candidateId !== last?.id && tr(" · 保留此前改动")}
        </span>
        <ForkSession session={session} state={state} disabled={locked || !channel.ready} confirm={fork}/>
        {candidate?.canReview && last?.id !== candidate.id &&
          <Button size="sm" variant="ghost" className="ml-auto shrink-0" onClick={() => review(candidate.id)}>{tr("审阅保留的候选")}</Button>}
      </div>}
      {!working && !closed && !reason && !locked && !error && channel.ready &&
        <RepeatNotice key={state.projectKey + ':' + id + ':' + last?.id} session={session} text={text} hasEvidence={!!evidence}/>}
      {reason && <p role="status" className="px-1 text-warn break-all">{reason}</p>}
      {error && <div role="alert" className="text-err break-all">{tr("草稿未保存 · ")}{error}
        <Button size="sm" onClick={() => void drafts.flush(id)}>{tr("重新保存")}</Button></div>}
      {available && !closed && !working && <label className="inline-flex items-center gap-1.5 px-1 cursor-pointer text-ink-secondary">
        <input type="checkbox" checked={optIn} disabled={locked || !channel.ready || !!reason}
          onChange={e => requestLive(e.target.checked)}/>{tr("本轮允许实时补充")}
        <span className="text-ink-muted">{tr("需再次确认，可能额外计量")}</span>
      </label>}
      {last?.guidance?.length && !notice && !locked ? <p role="status" className="text-ink-secondary px-1">
        {tr("最近补充 · ")}{receipts[last.guidance.at(-1)!.status]}
        {last.guidance.at(-1)!.status === 'unknown' && tr("，请核对记录，不会自动重发")}
      </p> : null}
      {steering && locked && <p role="status" className="px-1 text-ink-secondary">{tr("正在核对本轮补充，请等待确认…")}</p>}
      {notice && <p role="status" className="px-1 text-warn">{notice}</p>}
      <div className="px-3 py-2 rounded-2xl border border-line bg-surface focus-within:border-line-strong">
        {evidence && <EvidenceChip evidence={evidence} issue={issue} disabled={locked} remove={onClearEvidence}/>}
        <textarea aria-label={tr("工作草稿")} maxLength={maxPrompt} rows={2}
          className="w-full resize-none block leading-relaxed bg-transparent outline-none text-[13px] text-ink"
          placeholder={closed ? tr("仅在此处保存备注…") : steering ? tr("写下补充，默认保留到下一轮…") : working ? tr("先记下下一轮要求…") : candidateId ? tr("想在这份副本上改什么？") : tr("说明要完成的修改和验收要求…")}
          readOnly={locked} value={text} onBlur={() => void drafts.flush(id)}
          onChange={e => drafts.update(id,e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (!e.repeat) run();
            }
          }}/>
        <div className="flex gap-2 items-center mt-1">
          <span className="text-ink-secondary flex-1 min-w-0 text-[11px]">
            {steering ? (evidence ? tr("附图仅供下一轮使用") :
              ((text.trim() || remaining <= 0) && problem) || tr("默认存入下一轮 · 补充需确认，可能额外计量"))
              : working ? tr("仅存下一轮草稿，本轮不会收到") : locked ? tr("等待处理…") :
              closed ? tr("备注仅保存在本机，不会发送给成员") : (candidateId ? tr("修改后会重新检查") : tr("在隔离环境执行，开始前需确认"))}
            {steering ? ' · ' + text.length + '/' + maxGuidance + tr(" 字 · 剩余 ") + Math.max(0, remaining) + tr(" 条") : text.length > maxPrompt - 500 && ' · ' + text.length + '/' + maxPrompt}
          </span>
          {last?.phase === 'waiting' && !/排队|等待名额|并发|前置任务/.test(last.message) && <Button size="sm" className="shrink-0" onClick={() => assist(last.id)}>
            <CircleHelp size={13}/>{tr("前往协助")}
          </Button>}
          {steering && <Button size="sm" disabled={!canSend} className="shrink-0" title={problem} onClick={steer}>{tr("补充本轮")}</Button>}
          {working && last
            ? !headerStop && <Button variant="danger" size="sm" className="shrink-0" disabled={actions.stopping || last.phase === 'stopping'}
              onClick={() => actions.act(id,async () => {
                ++interruption.current;
                await channel.change({type:'stop',projectKey:state.projectKey,id,requestId:last.id});
              },true)}><Square size={11}/>{last.phase === 'stopping' ? tr("正在停止") : last.phase === 'waiting' && /排队|等待名额|并发/.test(last.message) ? tr("取消排队") : tr("停止本轮")}</Button>
            : !closed && <Button size="sm" variant="primary" className="shrink-0" disabled={!allowed} title="⌘ / Ctrl + Enter" onClick={run}>
              {candidateId ? tr("继续修改") : session.forkedFrom ? tr("从候选开始工作") : tr("开始工作")}<ArrowUp size={14}/>
            </Button>}
        </div>
      </div>
    </div>
  </footer>;
}
