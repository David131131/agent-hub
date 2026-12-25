import { InlineResults } from '../deliverables/InlineResults';
import { RecheckResults } from './RecheckResults';
import { useEffect, useState } from 'react';
import { ChevronRight, FileDiff, ListChecks } from 'lucide-react';
import type { WorkRound } from '../../shared/workSessions';
import { receipts } from './guidance';
import { Button } from '../ui/Button';
import { WorkPrompt, WorkReply, EvidenceBrief } from '../briefs/Brief';
import { roundNext } from '../briefs/model';
import { active, checkName, continuityName, elapsedLabel, phaseName, usage, verificationName } from './model';

export function ActivityClock({ started, lastToolAt, label }: { started: number; lastToolAt?: number; label: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="tabular-nums text-ink-secondary" role="timer">
    {label} {elapsedLabel(started, now)}
    {!!lastToolAt && <> · 上次工具活动 {elapsedLabel(lastToolAt, now)}前</>}
  </span>;
}

export function CheckActivity({ progress }: { progress: NonNullable<WorkRound['checkProgress']> }) {
  const [now, setNow] = useState(Date.now);
  const { index, total, name, started, lastOutput } = progress;
  useEffect(() => {
    if (!started) return;
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [started]);
  return <span className="flex flex-wrap items-center gap-x-2 tabular-nums" data-live-check="">
    <span role="status" className="text-activity">第 {index}/{total} 项 · {name}</span>
    <span className="text-ink-secondary">{!started ? '等待你确认' :
      <>已运行 {elapsedLabel(started, now)} · {lastOutput ? '上次输出 ' + elapsedLabel(lastOutput, now) + '前' : '等待首次输出'}</>}</span>
  </span>;
}

export function Phase({ round }: { round?: WorkRound }) {
  const tone = !round ? 'text-ink-muted' : ['failed','interrupted'].includes(round.phase) ? 'text-err'
    : ['waiting','pending','confirming'].includes(round.phase) ? 'text-warn'
    : active(round) ? 'text-activity' : round.phase === 'published' ? 'text-ok' : 'text-ink-secondary';
  return <span className={'shrink-0 font-medium ' + tone}>{round ? phaseName[round.phase] : '未开始'}</span>;
}

export function RoundView({ round, index, current, candidate, review, member }: {
  member?:string; round: WorkRound; index: number; current: boolean; candidate?: boolean; review: (id: string) => void;
}) {
  const { phase, activity, checks, files, verification } = round;
  const inProgress = active(round);
  const [expanded, setExpanded] = useState(false);
  const details = (current || expanded) && <div className="space-y-2.5 text-xs leading-relaxed [overflow-wrap:anywhere]">
    <div className="ml-auto w-fit max-w-[94%] px-3 py-2 rounded-2xl bg-hover text-[13px] whitespace-pre-wrap select-text">
      <WorkPrompt key={round.id} text={round.prompt}/>
    </div>
    <div className="flex items-center gap-2 flex-wrap">
      <strong>第 {index} 轮</strong>
      <Phase round={round}/>
      {round.revalidatedFrom && <span className="text-ink-secondary">本机复验 · 原记录 {round.revalidatedFrom}</span>}
      {current && inProgress && <ActivityClock key={round.id} started={round.started} label="本轮已过"
        lastToolAt={round.phase === 'running' ? round.lastToolAt : undefined} />}
      {round.taskId !== 'work' && <span className="text-ink-secondary select-text">任务 {round.taskId}</span>}
      {round.continuity && <span className="text-ink-muted">{continuityName[round.continuity]}</span>}
      <span className="ml-auto text-ink-muted">{new Date(round.started).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</span>
    </div>
    {round.message && !(inProgress && activity.at(-1) === round.message) && <p role={current ? 'status' : undefined} className={phase === 'failed' ? 'text-err' : 'text-ink-secondary'}>
      {round.message}
    </p>}
    {phase === 'interrupted' && <p className="text-warn">已找回工作记录，本轮不会自动重试。</p>}
    {!!round.guidance?.length && <details className="rounded-xl bg-hover px-3 py-2">
      <summary className="cursor-pointer">本轮补充 · {round.guidance.length} 条</summary>
      <ol className="mt-2 space-y-2">
        {round.guidance.map(item => <li key={item.id} className="border-t border-line pt-1">
          <span className={item.status === 'received' ? 'text-ok' : 'text-warn'}>{receipts[item.status]}</span>
          <time className="ml-2 text-ink-muted">{new Date(item.at).toLocaleTimeString()}</time>
          <p className="whitespace-pre-wrap select-text">{item.text}</p>
        </li>)}
      </ol>
    </details>}
    {inProgress && !!activity.length && <div role={current ? 'status' : undefined} className="border-l-2 border-line pl-3 space-y-1">
      {activity.slice(-3).map((label, i, list) => <div key={i}
        className={i === list.length - 1 ? 'text-ink' : 'text-ink-muted'}>{label}</div>)}
    </div>}
    <div className="border border-line bg-surface rounded-xl px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
        <span className="inline-flex items-center gap-1.5"><FileDiff size={14}/>{phase === 'checking'
          ? round.checkProgress?.candidateFiles !== undefined ? `候选涉及 ${round.checkProgress.candidateFiles} 个文件` : '正在核对文件'
          : `${files.length} 个变更文件`}</span>
        <span className={'inline-flex items-center gap-1.5 ' + (verification === 'failed' ? 'text-err' : verification === 'passed' ? 'text-ok' : 'text-ink-secondary')}>
          <ListChecks size={14}/>{verification ? verificationName[verification] : phase === 'checking' ? '检查中' : inProgress ? '等待检查结果' : '未记录检查结论'}
        </span>
        {round.canReview && <Button size="sm" className="ml-auto" onClick={() => review(round.id)}>
          {phase==='published'?'查看已采纳改动':'查看差异与审阅'}
        </Button>}
      </div>
      {phase==='checking' && <div className="space-y-1">
        <p>成员已结束，应用检查中。{checks.length > 0 && <>已返回 {checks.length} 项结果，详见检查记录。</>}</p>
        {round.checkProgress && <CheckActivity progress={round.checkProgress}/>}
        <p className="text-ink-muted">本地检查不调用模型，可以切到其他会话。</p>
      </div>}
      {!inProgress && <EvidenceBrief files={files} checks={checks} next={roundNext(round,!!candidate)}/>}
      <details className="group text-ink-secondary" onToggle={e => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({block:'nearest'});
      }}>
        <summary className="flex items-center gap-1 cursor-pointer hover:text-ink">
          <ChevronRight size={13} className="group-open:rotate-90 shrink-0"/>
          <span>版本与检查记录</span>
          {round.head && <code title={round.head} className="ml-auto">{round.head.slice(0,9)}</code>}
        </summary>
        <div className="mt-2 pt-2 border-t border-line space-y-2 select-text">
          {!current && <p>以下检查记录仅对应第 {index} 轮。</p>}
          {!current && <RecheckResults round={round}/>}
          <div>运行号　{round.id}</div>
          {round.approvedAt && <div>确认执行　{new Date(round.approvedAt).toLocaleString()}</div>}
          <div>起点　{round.from || '未记录'}</div>
          <div>本轮版本　{round.head || (inProgress ? '尚未生成' : '未记录')}</div>
          {!!files.length && <ul className="font-mono space-y-1">{files.map((file,i) => <li key={i}>{file}</li>)}</ul>}
          {checks.length ? checks.map((check,i) => <div key={i}>
            <span className={(check.state === 'failed' ? 'text-err' : check.state === 'passed' ? 'text-ok' : 'text-warn') + ' mr-2'}>
              {checkName[check.state]}
            </span>{check.name}{check.durationMs !== undefined && ' · ' + check.durationMs + ' ms'}
            {check.detail && <pre className="bg-hover rounded-lg p-2 mt-1 whitespace-pre-wrap break-all max-h-48 overflow-auto">{check.detail}</pre>}
          </div>) : <p>暂无检查明细</p>}
          {!!activity.length && <ol className="list-decimal pl-5">{activity.map((label,i) => <li key={i}>{label}</li>)}</ol>}
        </div>
      </details>
    </div>
    {round.answer && <div className="select-text space-y-1">
      <p className="text-ink-muted text-[11px]">{member || '成员'} 留言
        {round.ended ? ' · 本轮结束于 ' + new Date(round.ended).toLocaleString() : ''}
        {' · 进度以应用记录为准'}
      </p>
      {round.answerTruncated && <p className="text-warn">回复已截断，只能查看本机保留的部分。</p>}
      {round.answerTruncated===undefined && round.answer.length===600 &&
        <p className="text-warn">旧版记录可能不完整，请核对实际检查结果。</p>}
      <WorkReply text={round.answer} alwaysShow={inProgress || (!files.length && phase!=='failed' && phase!=='interrupted')}/>
    </div>}
    {current && candidate && round.head && round.canReview && ['pending','failed','published'].includes(phase) && (
      <div data-inline-candidate={phase==='published'?undefined:round.id} className="empty:hidden">
        <InlineResults key={round.phase} runId={round.id} />
      </div>
    )}
    <p className="text-ink-muted text-[11px]">{usage(round)}</p>
  </div>;
  if (current) return details;
  return <details className="border-b border-line pb-2" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary className="cursor-pointer flex items-center gap-1.5 py-1 text-ink-secondary hover:text-ink">
      <ChevronRight size={13} className={expanded ? 'shrink-0 rotate-90' : 'shrink-0'}/><span className="shrink-0">第 {index} 轮</span>
      <span className="truncate flex-1">{round.prompt}</span><Phase round={round}/>
    </summary>
    <div className="py-2">{details}</div>
  </details>;
}
