import { needsHelp, queued } from './progress';
import { tr } from '../../i18n/index.js';
import { RepeatNotice } from './RepeatNotice';
import { nextWork, sameFollowUp, type FollowUpRequest } from './followUp';
import { ForkSession } from './ForkSession';
import type { forkRequest } from './model';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, CircleHelp, Square } from 'lucide-react';
import type { WorkSession, WorkState } from '../../shared/workSessions';
import { guidanceProblem, liveRound, maxEntries, maxGuidance, receipts, steerCommand, supportsLive } from './guidance';
import { EvidenceChip } from './EvidenceChip';
import { groupOf, evidenceIssue, readEvidence, type Evidence } from './groups';
import { Button } from '../ui/Button';
import { active, blockReason, closedCandidate, currentCandidate, maxPrompt, runCommand, sameTarget } from './model';
import type { Channel } from './useWorkState';
import type { Drafts } from './useWorkDrafts';
import { agentMeta } from '../../shared/routing';
import { DraftAttachments } from '../DraftAttachments';
import { AttachmentButtons, AttachmentChips } from '../references';
import { resourceOnly } from '../../../../src/core/references/capabilities';
import { memberKinds, selectionIssue, sameFiles, uploads } from '../references/model';
import { useWorkFiles } from '../references/useWorkFiles';

export type Actions = {
  act: (id:string, operation:()=>Promise<void>, stop?:boolean) => void;
  pending: string; stopping: boolean;
};

export function Composer({ followUp, go, headerStop, fork, session, state, channel, drafts, actions, review, assist, evidence, onClearEvidence }: {
  followUp?: (command: FollowUpRequest) => void;
  go?: (id:string) => void;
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
  const input = useRef<HTMLTextAreaElement>(null);
  const [fileError, failFiles] = useState('');
  const attachments = useWorkFiles(state.projectKey, session);
  const member = state.members.find(m => m.id === session.member.id && m.fingerprint === session.member.fingerprint);
  const workResources = member?.engine === 'native' && session.member.engine === 'native';
  const kinds = memberKinds((!!member?.images && session.member.images !== false) ||
    (workResources && resourceOnly(session.member.id, 'file.png')));
  const resources = attachments.files.filter(f => resourceOnly(session.member.id, f.name));
  const [consent, setConsent] = useState<File[]>();
  const resourcesApproved = !resources.length || consent === attachments.files;
  const allFiles = evidence ? [evidence.file, ...attachments.files] : attachments.files;
  const hasFiles = attachments.files.length > 0;
  const fileIssue = hasFiles && selectionIssue(allFiles, { member: session.member.id, kinds, workResources });
  const canAttach = !!member && channel.ready && !locked;
  function addFiles(files: File[]) {
    if (!canAttach) return;
    const problem = selectionIssue([...allFiles, ...files], { member: session.member.id, kinds, workResources });
    failFiles(problem);
    if (!problem) attachments.set([...attachments.files, ...files]);
  }
  const target = useRef(false);
  const [optIn, requestLive] = useState(false);
  const [notice, notify] = useState('');
  const interruption = useRef(0);
  const available = supportsLive(state, session);
  const steering = available && liveRound(last);
  const remaining = maxEntries - (last?.guidance?.length ?? 0);
  const problem = last && steering ? guidanceProblem(last, text) : undefined;
  const canSend = steering && !problem && !actions.stopping && !locked && channel.ready && !evidence && !hasFiles;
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

  const allowed = resourcesApproved && !issue && !fileIssue && !working && !reason && channel.ready && !actions.pending &&
    !!text.trim() && text.length <= maxPrompt;
  function run() {
    if (!allowed) return;
    actions.act(id, async () => {
      await drafts.flush(id);
      if (!target.current) return;
      if (drafts.error(id)) throw Error(tr("草稿尚未保存，请先重新保存。"));
      const [attachment, files] = await Promise.all([evidence ? readEvidence(evidence) : undefined, uploads(attachments.files)]);
      if (!target.current) return;
      if (!sameFiles(attachments.current(), attachments.files)) throw Error(tr("草稿附件已变化，请核对后重试。"));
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
      if (files.length) {
        const match = snapshot.members.find(m => m.id === current.member.id && m.fingerprint === current.member.fingerprint);
        const native = match?.engine === 'native' && current.member.engine === 'native';
        const invalid = selectionIssue(allFiles, { member: current.member.id,
          kinds: memberKinds((!!match?.images && current.member.images !== false) ||
            (native && resourceOnly(current.member.id, 'file.png'))), workResources: native });
        if (invalid) throw Error(invalid);
      }
      const result = await channel.change({...runCommand(snapshot, current, text), ...(optIn ? { liveInput: true } : {}),
        ...(resources.length && { allowResources: true as const }),
        ...(attachment ? { evidence:attachment } : {}), ...(files.length ? { files } : {})});
      const row = result.sessions.find(s => s.id === id && s.member.id === session.member.id && s.member.fingerprint === session.member.fingerprint);
      const accepted = row?.rounds.at(-1);
      if (result.projectKey === state.projectKey && accepted && accepted.id !== last?.id) {
        if (evidence) onClearEvidence?.(evidence.file);
        if (files.length) attachments.set([]);
      }
    });
  }

  function steer() {
    if (!canSend || !last) return;
    const ticket = interruption.current;
    const guidanceId = crypto.randomUUID();
    notify('');
    actions.act(id, async () => {
      await drafts.flush(id);
      if (!target.current || interruption.current !== ticket || latest.current || attachments.current().length) return;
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
  const closed = closedCandidate(session);
  const [copiedNote, copyNote] = useState<{source:string; text:string}>();
  const noteSource = JSON.stringify([state.projectKey, id, candidateId, candidate?.head, candidate?.phase]);
  const withNote = copiedNote?.source === noteSource && copiedNote.text === text && !!text.trim();
  const fresh = closed && followUp ? nextWork(state, session, withNote ? text : undefined) : undefined;
  const next = fresh && state.sessions.find(s => sameFollowUp(s.followUpOf, fresh.source) &&
    s.member.id === session.member.id && s.member.fingerprint === fresh.fingerprint &&
    !s.rounds.length && !groupOf(state, s.id));
  const inherited = group && group.ids[1] === id && !candidateId && !session.rounds.length && !group.starting[1] && group.starting[0];
  return <footer className={'shrink-0 px-3 pb-3 pt-1 overflow-auto ' +
    (evidence || hasFiles ? 'max-h-[72%]' : 'max-h-[53%]')}>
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
        <RepeatNotice key={state.projectKey + ':' + id + ':' + last?.id} session={session} text={text} hasEvidence={!!evidence || hasFiles}/>}
      {fresh ? <div className="flex items-center gap-2 flex-wrap px-1 text-ink-secondary" data-follow-up="">
        <span className="flex-1 min-w-32 text-[11.5px] leading-4">
          {next ? next.title : tr("新建独立工作会话，沿用原成员。不会携带旧对话或自动发送。")}
        </span>
        {!next && !!text.trim() && <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" disabled={locked} checked={withNote}
            onChange={e=>copyNote(e.target.checked ? {source:noteSource, text} : undefined)}/>{tr("一并复制这条备注")}
        </label>}
        <Button size="sm" disabled={locked || !channel.ready} onClick={()=>next && go ? go(next.id) : followUp?.(fresh)}>
          {next ? tr("打开后续会话") : tr("基于当前项目继续")}
        </Button>
      </div> : reason && <p role="status" className="px-1 text-warn break-all">
        {closed && !member ? tr("这项工作的成员配置已更改，请在新会话中重新选人。") : tr(reason)}
      </p>}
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
      <DraftAttachments key={attachments.key} scope={state.projectKey+':work:'+id} count={attachments.files.length}/>
      {(fileIssue || fileError) && <p role="alert" className="text-err break-all">{fileIssue || fileError}</p>}
      <div className="px-3 py-2 rounded-2xl border border-line bg-surface focus-within:border-line-strong">
        {evidence && <EvidenceChip evidence={evidence} issue={issue} disabled={locked} remove={onClearEvidence}/>}
        <AttachmentChips files={attachments.files} disabled={locked} remove={i => {
          failFiles('');
          attachments.set(attachments.files.filter((_, index) => i !== index));
        }}/>
        {!!resources.length && <label className="flex items-start gap-2 text-xs leading-5 mb-1 text-ink-secondary cursor-pointer">
          <input type="checkbox" className="mt-1 shrink-0 accent-accent" checked={resourcesApproved} disabled={locked}
            aria-label={tr("允许作为资源文件使用")} onChange={event => setConsent(event.target.checked ? attachments.files : undefined)}/>
          <span className="break-all">{tr("仅作资源文件，可复制到开发副本，不按多模态输入解析。")} {resources.map(f=>f.name).join(' · ')}</span>
        </label>}
        <textarea ref={input} aria-label={tr("工作草稿")} maxLength={maxPrompt} rows={2}
          className="w-full resize-none block leading-relaxed bg-transparent outline-none text-[13px] text-ink"
          placeholder={closed ? tr("仅在此处保存备注…") : steering ? tr("写下补充，默认保留到下一轮…") : working ? tr("先记下下一轮要求…") : candidateId ? tr("想在这份副本上改什么？") : tr("说明要完成的修改和验收要求…")}
          readOnly={locked} value={text} onBlur={() => void drafts.flush(id)}
          onPaste={e => {
            if (!closed && canAttach && e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(Array.from(e.clipboardData.files));
            }
          }}
          onChange={e => drafts.update(id,e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (!e.repeat) run();
            }
          }}/>
        <div className="sticky bottom-0 bg-surface flex flex-wrap gap-1 items-center mt-1">
          {!closed && <AttachmentButtons scope={attachments.key} projectKey={state.projectKey} files={allFiles}
            member={session.member.id} kinds={kinds} workResources={workResources} recipient={agentMeta(session.member.id).shortName}
            disabled={!canAttach} inputRef={input} onAdd={addFiles}/>}
          <span className="text-ink-secondary grow basis-24 min-w-0 text-[11px]">
            {steering ? (hasFiles ? tr("附件仅供下一轮使用，不能实时补充。") : evidence ? tr("附图仅供下一轮使用") :
              ((text.trim() || remaining <= 0) && problem) || tr("默认存入下一轮 · 补充需确认，可能额外计量"))
              : working ? tr("仅存下一轮草稿，本轮不会收到") : locked ? tr("等待处理…") :
              closed ? tr("备注仅保存在本机，不会发送给成员") : hasFiles ? tr("仅发给 {0}，开始前需确认。",agentMeta(session.member.id).shortName) :
              (candidateId ? tr("修改后会重新检查") : tr("在隔离环境执行，开始前需确认"))}
            {steering ? ' · ' + text.length + '/' + maxGuidance + tr(" 字 · 剩余 ") + Math.max(0, remaining) + tr(" 条") : text.length > maxPrompt - 500 && ' · ' + text.length + '/' + maxPrompt}
          </span>
          {last && needsHelp(last) && <Button size="sm" className="shrink-0" onClick={() => assist(last.id)}>
            <CircleHelp size={13}/>{tr("前往协助")}
          </Button>}
          {steering && <Button size="sm" disabled={!canSend} className="shrink-0" title={problem} onClick={steer}>{tr("补充本轮")}</Button>}
          {working && last
            ? !headerStop && <Button variant="danger" size="sm" className="shrink-0" disabled={actions.stopping || last.phase === 'stopping'}
              onClick={() => actions.act(id,async () => {
                ++interruption.current;
                await channel.change({type:'stop',projectKey:state.projectKey,id,requestId:last.id});
              },true)}><Square size={11}/>{last.phase === 'stopping' ? tr("正在停止") : queued(last) ? tr("取消排队") : tr("停止本轮")}</Button>
            : !closed && <Button size="sm" variant="primary" className="shrink-0" disabled={!allowed} title="⌘ / Ctrl + Enter" onClick={run}>
              {candidateId ? tr("继续修改") : session.forkedFrom ? tr("从候选开始工作") : tr("开始工作")}<ArrowUp size={14}/>
            </Button>}
        </div>
      </div>
    </div>
  </footer>;
}
