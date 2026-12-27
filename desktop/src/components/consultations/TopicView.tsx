import { ContextPicker, ContextNote, LastAnswer, TurnUsage, type ContextChoice } from './ContextPicker';
import { DraftAttachments } from '../DraftAttachments';
import { SourceReceiver } from '../inspection/SourceDraft';
import { tr } from '../../i18n/index.js';
import { TitleSlot, useWorkbench } from '../workbench';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Pencil, Quote, Square, Trash2 } from 'lucide-react';
import type { ConsultationMember, ConsultationProps, ConsultationState, ConsultationTopic } from '../../shared/consultations';
import { AttachmentButtons, AttachmentChips } from '../references';
import { memberKinds, sameFiles, selectionIssue, uploads } from '../references/model';
import { Button } from '../ui/Button';
import { Panel } from '../deliverables/Panel';
import { RichText } from '../ui/RichText';
import { AgentDot } from '../ui/Icons';
import { attribution, binding, busy, checkFiles, memberDetail, phaseLabel, taskSources, textLimit } from './model';
import { useGroupAction } from '../workSessions/useGroupAction';
import { ReviewReturn } from './ReviewReturn';
import type { Channel } from '../workSessions/useWorkState';
import { Excerpt, type Source } from './Excerpt';
import type { Drafts } from './useDrafts';
import type { useConsultations } from './useConsultations';

function failureNote(name:string, note:string|undefined, question:boolean) {
  const detail=note?.replace(/^(?:咨询失败[，。]?|未收到有效答复。)/,'').replace(/(?:没有|未)自动重试。?$/,'');
  const reason=!detail || /检查连接和本机日志|未能完成咨询，请检查接收方和连接/.test(detail)?'':detail;
  return [tr("这次没拿到 ")+name+tr(" 的回复。"),reason,question?tr("原问题还在，未自动重发。"):tr("未自动重发。")].filter(Boolean).join('');
}

type Props = Pick<ConsultationProps, 'workspace' | 'onBringBack'> & {
  visible?: boolean;
  workChannel?: Channel;
  onOpenWork?: (id: string)=>void;
  state: ConsultationState;
  topic: ConsultationTopic;
  session: ReturnType<typeof useConsultations>;
  drafts: Drafts;
  pending: string;
  stopping: boolean;
  act: (id: string, operation: () => Promise<void>, stop?: boolean) => Promise<void>;
  create: (member: ConsultationMember) => void;
  creating: boolean;
  onDeleted: () => void;
  jump: (id: string) => void;
};

export function TopicView({ visible=true, workChannel, onOpenWork, state, topic, session, drafts, workspace, act, pending, stopping, onDeleted, onBringBack, create, creating, jump }: Props) {
  const { id, member: recipient, messages, requestId, phase } = topic;
  const { projectKey } = state;
  const { change } = session;
  const { member, obsolete, reason } = binding(topic, state);
  const active = busy(topic);
  const after = messages.at(-1)?.id ?? null;
  const [selectionMode, setSelectionMode] = useState<{id:string; after:string|null; value:ContextChoice}>();
  const context:ContextChoice = selectionMode?.id===id && selectionMode.after===after
    ? selectionMode.value : topic.nativeReady ? 'resume' : 'recent';
  const other = state.topics.find(t => t.id !== id && busy(t));
  const shell=useWorkbench();
  const [dialog, modal] = useState<'rename' | 'delete' | 'quote' | 'return' | 'start'>();
  const draftAttempt = useRef(0);
  const createDraft = useGroupAction();
  const worker = !topic.reviewSource && !reason && !session.error && onOpenWork && workChannel?.ready &&
    workChannel.state?.projectKey===projectKey ? workChannel.state.members.find(m=>m.id===recipient.id && !m.blocked) : undefined;
  const [title, rename] = useState(topic.title);
  const [source, choose] = useState<Source>();
  const [selection, select] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const [fileError, setFileError] = useState('');
  const [count, show] = useState(30);
  const feed = useRef<HTMLDivElement>(null);
  const live = useRef(false);
  const previousHeight = useRef(0);
  const text = drafts.text(topic);
  const attachments = drafts.files.get(id) ?? [];
  const kinds = memberKinds(recipient.images && !!member?.images);
  const fileIssue = selectionIssue(attachments, { member: recipient.id, kinds, limit: 4 });
  const edit = drafts.edits.get(id);
  const blocked = !!pending || !!session.error || !!reason || !!other || active;
  const allowed = !blocked && !fileIssue && !!text.trim() && text.length <= textLimit;
  const close = () => { draftAttempt.current++; modal(undefined); };

  useLayoutEffect(() => {
    live.current = visible;
    if(!visible) close();
    return () => { live.current = false; };
  }, [visible]);

  useLayoutEffect(() => {
    const box = feed.current!;
    box.scrollTop = box.scrollHeight - previousHeight.current;
    previousHeight.current = 0;
  }, [messages.at(-1)?.id, count]);

  function send() {
    if (!allowed) return;
    void act(id, async () => {
      checkFiles(attachments, recipient.images && !!member?.images, recipient.id);
      const [files] = await Promise.all([
        uploads(attachments),
        drafts.flush(id),
      ]);
      // Do not dispatch if the user left during file IO or the binding changed under us.
      if (!live.current) return;
      const latest = session.current.current;
      const row = latest?.topics.find(t => t.id === id);
      if (!latest || latest.projectKey !== projectKey || !row || (row.messages.at(-1)?.id ?? null)!==after ||
        row.nativeReady!==topic.nativeReady || row.member.id !== recipient.id || row.member.fingerprint !== recipient.fingerprint ||
        !sameFiles(attachments, drafts.files.get(id) ?? []) ||
        binding(row, latest).reason || latest.topics.some(busy)) throw Error(tr("话题状态已变化，请核对后再发送。"));
      checkFiles(attachments, row.member.images && !!binding(row, latest).member?.images, recipient.id);
      await change({ type: 'send', projectKey, id, fingerprint: recipient.fingerprint, text, after,
        ...(recipient.continuation==='transcript' ? {context} : {}),
        ...(files.length ? { files } : {}) });
      drafts.clear(id);
    });
  }

  function updateFiles(next: File[]) {
    try {
      checkFiles(next, recipient.images && !!member?.images, recipient.id);
      drafts.attach(id, next);
      setFileError('');
    } catch (e) {
      setFileError((e as Error).message);
    }
  }

  function acceptChange() {
    const remove = dialog === 'delete';
    close();
    void act(id, async () => {
      if (remove) {
        await drafts.flush(id);
        if (!live.current) return;
        await change({ type: 'delete', id, projectKey });
        drafts.clear(id);
        if (live.current) onDeleted();
      } else {
        await change({ type: 'rename', id, projectKey, title: title.trim() });
      }
    });
  }

  const leadSources: Source[] = dialog === 'quote' ? workspace.messages.filter(m =>
    (m.role === 'lead' || m.role === 'user' || m.role === 'review') && !m.isError && m.content.trim()).reverse()
    .map(m => ({ id: 'message-' + m.id, name: m.role === 'user' ? tr("我") : m.role === 'lead' ? 'Lead' : tr("评审"), text: m.content })) : [];
  if (dialog === 'quote') leadSources.push(...taskSources(workspace));
  const separator = text ? '\n\n' : '';
  const failedQuestion = phase === 'failed' && messages.at(-1)?.role === 'user' ? messages.at(-1) : undefined;
  const note = phase==='failed' ? failureNote(recipient.name,topic.note,!!failedQuestion)
    : [phaseLabel[phase],topic.note && tr(topic.note)].filter(Boolean).join(' · ');
  const leadName=tr("负责人 · ")+(workspace.conversationTitle || tr("当前主对话"));
  const canReturn=()=>{
    const latest=session.current.current;
    return live.current && latest?.projectKey===projectKey && !!latest.topics.find(t=>t.id===id &&
      t.member.fingerprint===recipient.fingerprint && t.messages.some(m=>m.id===source?.id &&
        m.role==='assistant' && m.text.replace(/\r\n?/g,'\n')===source.text));
  };
  function selectReply(button:HTMLButtonElement, message:{id:string; text:string}, destination:'return'|'start') {
    const range = window.getSelection();
    const container = button.closest('article')?.querySelector('[data-reply]');
    const part = range && container?.contains(range.anchorNode) && container.contains(range.focusNode) ? range.toString() : '';
    const original = message.text.replace(/\r\n?/g,'\n');
    select(part && original.includes(part) ? part : '');
    choose({ id: message.id, name: recipient.name + ' · ' + topic.title, text: original });
    modal(destination);
  }
  function bringBack(part:string) {
    if(!canReturn())return;
    close();
    onBringBack(part);
  }
  return <section className="flex flex-col min-h-0 flex-1" aria-label={tr("独立话题")}>
    {visible && !obsolete && !pending && <SourceReceiver dir={session.dir} kind="consult" id={id}
      draft={text} limit={textLimit} update={value=>drafts.update(id,value)}/>}
    <TitleSlot>
    <div className={shell?'flex items-center min-w-0 gap-1.5 w-full':'flex items-center gap-1 px-4 py-2.5 border-b border-line shrink-0'}>
      {shell && <span className="shrink-0 text-ink-muted">{tr("单独讨论")}</span>}
      <div className={shell?'flex-1 flex items-center gap-2 min-w-0':'flex-1 min-w-0'}>
        <button className="truncate font-medium text-[13px] cursor-pointer disabled:cursor-default" title={topic.title}
          disabled={!!pending || active || obsolete} onClick={()=>{rename(topic.title);modal('rename');}}>{topic.title}</button>
        <div className={shell?'flex items-center gap-1.5 bg-hover rounded-full px-2 py-1 shrink-0 max-w-[46%]':'flex items-center gap-1.5 mt-1 text-ink-secondary'} title={memberDetail(recipient)}>
          <AgentDot agent={recipient.id} size="xs"/>
          <span className="truncate">{recipient.name}{!shell && ' · '+memberDetail(recipient)}</span>{shell && <span className="shrink-0">{tr("· 只读")}</span>}
        </div>
      </div>
      <Button variant="ghost" size="sm" aria-label={tr("重命名话题")} disabled={!!pending || active || obsolete}
        onClick={() => { rename(topic.title); modal('rename'); }}><Pencil size={14}/></Button>
      <Button variant="ghost" size="sm" aria-label={tr("删除话题")} disabled={!!pending || active}
        onClick={() => modal('delete')}><Trash2 size={14}/></Button>
      {shell && active && <Button size="sm" variant="danger" className="shrink-0" disabled={stopping || phase==='stopping' || !requestId}
        onClick={()=>requestId && act(id,async()=>{await change({type:'stop',projectKey,id,requestId});},true)}>
        <Square size={11}/>{phase==='queued'?tr("取消排队"):tr("停止咨询")}</Button>}
    </div>
    </TitleSlot>
    <div ref={feed} className="flex-1 min-h-0 overflow-auto px-4 py-3">
      <div className="max-w-3xl mx-auto space-y-4">
        {messages.length > count && <Button size="sm" onClick={() => {
          previousHeight.current = feed.current!.scrollHeight; show(count + 30);
        }}>{tr("查看更早的消息")}</Button>}
        {!messages.length && <div className="py-4 text-ink-secondary leading-relaxed">
          <h3 className="font-medium text-ink text-[14px] mb-1 break-all">{tr("与 ")}{recipient.name}{tr(" 单独讨论")}</h3>
          {tr("不会改文件，也不会自动带入主对话。可选取文字或添加附件。")}
        </div>}
        {messages.slice(-count).map(m => m.role === 'user' ?
          <div key={m.id} className="ml-auto w-fit max-w-[92%] bg-hover px-3.5 py-2.5 rounded-2xl whitespace-pre-wrap break-all text-[13px] leading-relaxed select-text">
            {m.text}
            {m.files?.map((name, i) => <div key={i} className="text-ink-secondary text-xs mt-1">{tr("附件 · ")}{name}</div>)}
          </div> :
          <article key={m.id} className="min-w-0">
            <div className="flex items-center gap-1.5 mb-1">
              <AgentDot agent={recipient.id}/><strong className="truncate">{recipient.name}</strong>
              <span className="text-ink-muted shrink-0">{new Date(m.at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}</span>
              <div className="flex flex-wrap ml-auto justify-end">
                <Button size="sm" variant="ghost" onMouseDown={e => e.preventDefault()}
                  onClick={e=>selectReply(e.currentTarget,m,'return')}><Quote size={12}/>{topic.reviewSource?tr("带回复核意见"):tr("选段带给负责人")}</Button>
                {worker && <Button size="sm" variant="ghost" onMouseDown={e=>e.preventDefault()}
                  onClick={e=>selectReply(e.currentTarget,m,'start')}>{tr("用这段建议开始修改")}</Button>}
              </div>
            </div>
            <div data-reply="" className="select-text"><RichText text={m.text}/></div>
          </article>)}
      </div>
    </div>
    <footer className="shrink-0 px-3 pb-3 pt-1 max-h-[60%] overflow-auto">
      <div className="mx-auto max-w-3xl space-y-2">
        {note && <p role="status" className={'px-1 break-all max-h-14 overflow-auto ' +
          (phase === 'failed' || phase === 'interrupted' ? 'text-err' : 'text-activity')}>{note}</p>}
        {failedQuestion && !attachments.length && !obsolete && (!text || !!failedQuestion.files?.length) && <div className="flex flex-wrap items-center gap-2">
          {!text && <Button variant="secondary" size="sm" disabled={!!pending || !!session.error} onClick={() => {
            if (!drafts.text(topic) && !drafts.files.has(id)) drafts.update(id, failedQuestion.text);
          }}>{tr("恢复问题到草稿")}</Button>}
          {!!failedQuestion.files?.length && <span className="text-ink-muted">{tr("请重新选择附件。")}</span>}
        </div>}
        {reason && <div className="bg-warn-soft text-warn p-2 rounded-lg break-all">
          {reason}
          {obsolete && member && <div className="mt-1 text-ink-secondary">
            {member.name} · {memberDetail(member)}
            {member.blocked ? <p className="text-warn">{tr(member.blocked)}</p> :
              <Button size="sm" className="ml-2" disabled={creating || !!session.error}
                onClick={() => create(member)}>{tr("以当前配置新建话题")}</Button>}
          </div>}
        </div>}
        {other && <button onClick={() => jump(other.id)} className="text-activity text-left px-1 cursor-pointer hover:underline break-all">
          {other.member.name}{tr(" 正在处理「")}{other.title}{tr("」，完成或停止后可发送。查看咨询")}
        </button>}
        {!blocked && <>
          <LastAnswer topic={topic} text={text} hasFiles={!!attachments.length}/>
          <ContextNote topic={topic} choice={context}/>
        </>}
        <DraftAttachments key={projectKey+id} scope={projectKey+':consult:'+id} count={attachments.length}/>
        {(fileIssue || fileError) && <p role="alert" className="text-err break-all">{fileIssue || fileError}</p>}
        {edit?.error && <p role="alert" className="text-err break-all">{tr("草稿未保存 · ")}{edit.error}
          <Button size="sm" variant="ghost" onClick={() => void drafts.flush(id)}>{tr("重新保存")}</Button></p>}
        {(!obsolete || text || active || attachments.length > 0) && <div className="bg-surface border border-line rounded-2xl px-3 py-2 focus-within:border-line-strong">
          <AttachmentChips files={attachments} disabled={pending === id} remove={i => {
            drafts.attach(id,attachments.filter((_, j) => i !== j));
            setFileError('');
          }}/>
          <textarea ref={input} aria-label={tr("独立咨询草稿")} className="block w-full bg-transparent outline-none resize-none text-[13px] leading-relaxed"
            rows={2} value={text} maxLength={textLimit} readOnly={obsolete || pending === id}
            placeholder={tr("问 ") + recipient.name + tr("，Shift + Enter 换行")}
            onPaste={e => {
              if (!obsolete && pending !== id && e.clipboardData.files.length) {
                e.preventDefault();
                updateFiles([...attachments,...Array.from(e.clipboardData.files)]);
              }
            }}
            onChange={e => drafts.update(id, e.target.value)} onBlur={() => void drafts.flush(id)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                if (!e.repeat) send();
              }
            }}/>
          <div className="flex flex-wrap items-center gap-1 mt-1">
            <AttachmentButtons projectKey={projectKey} scope={JSON.stringify(['consult',id,recipient.fingerprint])}
              member={recipient.id} kinds={kinds} recipient={recipient.name} limit={4}
              disabled={obsolete || pending === id || !!session.error || !visible} inputRef={input}
              files={attachments} onAdd={next => updateFiles([...attachments,...next])}/>
            <Button size="sm" variant="ghost" className="shrink-0" disabled={obsolete || pending === id}
              onClick={() => modal('quote')}><Quote size={13}/>{tr("引用主对话")}</Button>
            {!active && <ContextPicker topic={topic} value={context} disabled={blocked} canStart={!!member?.canStartNative}
              onChange={value=>setSelectionMode({id,after,value})}/>}
            {text.length > textLimit - 500 && <span className="truncate text-ink-muted">{text.length}/{textLimit}</span>}
            {active ? shell ? <span role="status" className="ml-auto">{phaseLabel[phase]}</span> : <Button size="sm" className="ml-auto shrink-0" variant="danger"
              disabled={stopping || phase === 'stopping' || !requestId} onClick={() => requestId && act(id, async () => {
                await change({ type: 'stop', projectKey, id, requestId });
              }, true)}><Square size={11}/>{phase === 'queued' ? tr("取消排队") : tr("停止咨询")}</Button>
            : <Button size="sm" className="ml-auto min-w-0" variant="primary" disabled={!allowed} onClick={send}>
              <span className="truncate">{tr("发送给 ")}{recipient.name}</span><ArrowUp size={14} className="shrink-0"/>
            </Button>}
          </div>
        </div>}
        <div className="flex gap-x-2 gap-y-1 flex-wrap justify-between text-[11px] text-ink-secondary px-1">
          <span>{recipient.engine === 'native' ? tr("只读 · 可按权限查看当前项目") : recipient.engine === 'api' ? tr("云端只读 · 发送本话题与所选材料") : tr("本机只读 · 本话题与所选材料")}</span>
          <details className="text-right"><summary className="cursor-pointer">{tr("用量")}</summary>
            {topic.calls}{tr(" 次调用 · ")}{topic.tokens == null ? tr("Token 未上报") : topic.tokens.toLocaleString() + ' Token'}
            <TurnUsage message={messages.at(-1)}/>
          </details>
        </div>
      </div>
    </footer>
    {(dialog === 'delete' || dialog === 'rename') && <Panel title={dialog === 'delete' ? tr("删除话题") : tr("重命名话题")} close={close}>
      {dialog === 'delete' ? <p className="break-all">{tr("将删除「")}{topic.title}{tr("」的咨询记录和草稿。此操作无法撤销。")}</p>
        : <input aria-label={tr("话题名称")} className="rounded-lg border border-line p-2 bg-canvas" maxLength={80}
          value={title} onChange={e => rename(e.target.value)} autoFocus/>}
      <div className="flex gap-2 justify-end">
        <Button onClick={close}>{tr("取消")}</Button>
        <Button variant={dialog === 'delete' ? 'danger' : 'primary'} disabled={active || !!pending || (dialog === 'rename' && (!title.trim() || obsolete))}
          onClick={acceptChange}>{dialog === 'delete' ? tr("确认删除") : tr("保存名称")}</Button>
      </div>
    </Panel>}
    {dialog === 'quote' && !obsolete && <Excerpt sources={leadSources} recipient={recipient.name}
      limit={Math.max(0, textLimit - text.length - separator.length)} close={close}
      accept={part => { drafts.update(id, text + separator + part); close(); }}/>}
    {dialog==='start' && visible && source && <Excerpt sources={[source]} initial={selection} credit={source.name}
      recipient={recipient.name} limit={16000} close={close} accept={()=>{}} work={{
        newTask:true, label:tr("新建工作草稿"), pending:createDraft.pending, blocked:!worker,
        info:<div className="text-xs text-ink-secondary">
          {worker ? <p>{worker.label}{tr(" · 从当前项目新开副本，不沿用先前的改动。执行前需确认版本和权限。")}</p>
            : <p role="alert">{tr("成员或项目已变化，请重新选择。")}</p>}
          {createDraft.error && <p className="text-err" role="alert">{createDraft.error}</p>}
        </div>,
        append:part=>{
          if(!worker || !workChannel || !onOpenWork || !canReturn()) return;
          const attempt=++draftAttempt.current;
          const previous=workChannel.current.current?.sessions;
          void createDraft.run(async()=>{
            const next=await workChannel.change({type:'create',projectKey,member:worker.id,fingerprint:worker.fingerprint,
              suggestion:{topicId:id,messageId:source.id,text:part}});
            if(attempt!==draftAttempt.current || !createDraft.alive.current || !canReturn()) return;
            const row=next.sessions[0];
            if(!row || !previous || previous.some(s=>s.id===row.id) || row.member.id!==worker.id ||
              row.member.fingerprint!==worker.fingerprint || row.draft!==part || next.projectKey!==projectKey ||
              !workChannel.current.current?.sessions.some(s=>s.id===row.id && s.draft===part))
              throw Error(tr("无法定位新草稿，请在会话列表核对。"));
            close();
            onOpenWork(row.id);
          });
        },
      }}/>}
    {dialog === 'return' && visible && source && (topic.reviewSource ?
      <ReviewReturn topic={topic} origin={topic.reviewSource} initial={selection} source={source} close={close}
        recipient={leadName} lead={bringBack} live={canReturn} channel={workChannel} onOpenWork={onOpenWork}
        verifyLead={async part=>{
          await change({type:'verifyReviewQuote',projectKey,id,messageId:source.id,text:part});
          if(!canReturn())throw Error(tr("原讨论或项目已变化，请重新选取。"));
        }}
        blocked={session.error || reason || (topic.reviewSource.projectKey!==projectKey?tr("项目已变化，请重新选择。"):undefined)}/> :
      <Excerpt sources={[source]} initial={selection} credit={attribution(recipient, session.dir)}
        recipient={leadName} limit={textLimit} close={close} accept={bringBack}/>)}
  </section>;
}
