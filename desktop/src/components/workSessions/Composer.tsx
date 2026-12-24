import { useLayoutEffect, useRef } from 'react';
import { ArrowUp, CircleHelp, Square } from 'lucide-react';
import type { WorkSession, WorkState } from '../../shared/workSessions';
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

export function Composer({ session, state, channel, drafts, actions, review, assist, evidence, onClearEvidence }: {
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
  const latest = useRef(evidence);
  useLayoutEffect(()=>{ latest.current = evidence; },[evidence]);
  const issue = evidence && (evidenceIssue(state,session,evidence) || (!onClearEvidence ? '请重新打开项目以核对截图。' : undefined));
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
      if (drafts.error(id)) throw Error('草稿尚未保存，请先重新保存。');
      const attachment = evidence ? await readEvidence(evidence) : undefined;
      if (!target.current) return;
      if (latest.current?.file!==evidence?.file || latest.current?.runId!==evidence?.runId || latest.current?.head!==evidence?.head) {
        throw Error('本轮截图已变化，请重新确认。');
      }
      const snapshot = channel.current.current;
      const current = snapshot?.sessions.find(s => s.id === id);
      if (!snapshot || snapshot.projectKey !== state.projectKey || !current || !sameTarget(session,current) || groupOf(snapshot,id)?.id !== group?.id) {
        throw Error('成员或工作版本已变化，请核对后再确认。');
      }
      if (evidence) {
        const problem = evidenceIssue(snapshot,current,evidence);
        if (problem) throw Error(problem);
      }
      const result = await channel.change({...runCommand(snapshot, current, text),...(attachment ? { evidence:attachment } : {})});
      const accepted = result.sessions.find(s=>s.id===id)?.rounds.at(-1);
      if (evidence && accepted && accepted.id!==last?.id) onClearEvidence?.(evidence.file);
    });
  }

  const source = candidate?.head || candidateId;
  const inherited = group && group.ids[1] === id && !candidateId && !session.rounds.length && !group.starting[1] && group.starting[0];
  return <footer className="shrink-0 px-3 pb-3 pt-1 max-h-[53%] overflow-auto">
    <div className="max-w-3xl mx-auto space-y-1.5">
      {inherited && !group?.afterFirst && <p className="text-ink-secondary px-1 truncate" title={inherited}>从 A 的受邀版本继续 · {inherited.slice(0,10)}</p>}
      {candidateId && <div className="px-1 flex items-center gap-2 text-ink-secondary">
        <span className="truncate" title={source}>
          {working ? '保留的候选' : '继续修改候选'} <code>{candidate?.head ? source?.slice(0,10) : '运行号 ' + candidateId}</code>
          {!working && candidateId !== last?.id && ' · 保留此前改动'}
        </span>
        {candidate?.canReview && last?.id !== candidate.id &&
          <Button size="sm" variant="ghost" className="ml-auto shrink-0" onClick={() => review(candidate.id)}>审阅保留的候选</Button>}
      </div>}
      {reason && <p role="status" className="px-1 text-warn break-all">{reason}</p>}
      {error && <div role="alert" className="text-err break-all">草稿未保存 · {error}
        <Button size="sm" onClick={() => void drafts.flush(id)}>重新保存</Button></div>}
      <div className="px-3 py-2 rounded-2xl border border-line bg-surface focus-within:border-line-strong">
        {evidence && <EvidenceChip evidence={evidence} issue={issue} disabled={locked} remove={onClearEvidence}/>}
        <textarea aria-label="工作草稿" maxLength={maxPrompt} rows={2}
          className="w-full resize-none block leading-relaxed bg-transparent outline-none text-[13px] text-ink"
          placeholder={working ? '先记下下一轮要求…' : candidateId ? '在当前候选上继续修改…' : '说明要完成的修改和验收要求…'}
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
            {working ? '仅存下一轮草稿，本轮不会收到' : locked ? '等待处理…' :
              (candidateId ? '保留候选，修改后重新检查' : '在隔离环境执行，开始前需确认')}
            {text.length > maxPrompt - 500 && ' · ' + text.length + '/' + maxPrompt}
          </span>
          {last?.phase === 'waiting' && !/排队|等待名额|并发|前置任务/.test(last.message) && <Button size="sm" className="shrink-0" onClick={() => assist(last.id)}>
            <CircleHelp size={13}/>前往协助
          </Button>}
          {working && last
            ? <Button variant="danger" size="sm" className="shrink-0" disabled={actions.stopping || last.phase === 'stopping'}
              onClick={() => actions.act(id,async () => {
                await channel.change({type:'stop',projectKey:state.projectKey,id,requestId:last.id});
              },true)}><Square size={11}/>{last.phase === 'stopping' ? '正在停止' : last.phase === 'waiting' && /排队|等待名额|并发/.test(last.message) ? '取消排队' : '停止本轮'}</Button>
            : <Button size="sm" variant="primary" className="shrink-0" disabled={!allowed} title="⌘ / Ctrl + Enter" onClick={run}>
              {candidateId ? '继续修改' : '开始工作'}<ArrowUp size={14}/>
            </Button>}
        </div>
      </div>
    </div>
  </footer>;
}
