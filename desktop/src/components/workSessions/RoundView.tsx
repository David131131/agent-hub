import { tr } from '../../i18n/index.js';
import { InlineResults } from '../deliverables/InlineResults';
import { RecheckResults } from './RecheckResults';
import { useEffect, useState } from 'react';
import { ChevronRight, FileDiff } from 'lucide-react';
import type { WorkRound } from '../../shared/workSessions';
import { receipts } from './guidance';
import { Button } from '../ui/Button';
import { WorkPrompt } from '../briefs/Brief';
import { CheckSummary, ResultReply } from '../briefs/Report';
import { checkEvidence, type Inspect } from '../briefs/result';
import { active, checkName, continuityName, elapsedLabel, phaseName, usage } from './model';

export function ActivityClock({ started, lastToolAt, label }: { started: number; lastToolAt?: number; label: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums text-ink-secondary" role="timer">
      {label} {elapsedLabel(started, now)}
      {!!lastToolAt && <>{tr(" · 上次工具活动 ")}{elapsedLabel(lastToolAt, now)}{tr("前")}</>}
    </span>
  );
}

export function CheckActivity({ progress }: { progress: NonNullable<WorkRound['checkProgress']> }) {
  const [now, setNow] = useState(Date.now);
  const { index, total, name, started, lastOutput } = progress;
  useEffect(() => {
    if (!started) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [started]);
  return (
    <span className="flex flex-wrap items-center gap-x-2 tabular-nums" data-live-check="">
      <span role="status" className="text-activity">
        {tr("第 ")}{index}/{total}{tr(" 项 · ")}{name}
      </span>
      <span className="text-ink-secondary">
        {!started ? (
          tr("等待你确认")
        ) : (
          <>
            {tr("已运行 ")}{elapsedLabel(started, now)} ·{' '}
            {lastOutput ? tr("上次输出 ") + elapsedLabel(lastOutput, now) + tr("前") : tr("等待首次输出")}
          </>
        )}
      </span>
    </span>
  );
}

export function Phase({ round }: { round?: WorkRound }) {
  const tone = !round
    ? 'text-ink-muted'
    : ['failed', 'interrupted'].includes(round.phase)
      ? 'text-err'
      : ['waiting', 'pending', 'confirming'].includes(round.phase)
        ? 'text-warn'
        : active(round)
          ? 'text-activity'
          : round.phase === 'published'
            ? 'text-ok'
            : 'text-ink-secondary';
  return <span className={'shrink-0 font-medium ' + tone}>{round ? phaseName[round.phase] : tr("未开始")}</span>;
}

export function RoundView({
  round,
  index,
  current,
  candidate,
  review,
  member,
  consult,
  onInspect,
}: {
  onInspect?: Inspect;
  member?: string;
  consult?: React.ReactNode;
  round: WorkRound;
  index: number;
  current: boolean;
  candidate?: boolean;
  review: (id: string) => void;
}) {
  const { phase, activity, checks, files, verification } = round;
  const inProgress = active(round);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState(false);
  const evidence = checkEvidence(checks, verification);
  const inspect = !inProgress && onInspect;
  const showPreview =
    current && candidate && !!round.head && round.canReview && ['pending', 'failed', 'published'].includes(phase);
  const published = phase === 'published';
  const pending = phase === 'pending';
  const needsReview = current && pending && candidate && !!round.head && !evidence.failed;
  const receipt = round.guidance?.find((item) => item.status !== 'received');
  const checkSummary = (!inProgress || evidence.failed) && (
    <CheckSummary
      evidence={evidence}
      blocked={pending && candidate && evidence.failed && !round.message?.includes('不能采纳')}
      historical={
        !current ||
        phase === 'discarded' ||
        phase === 'reverted' ||
        (pending && (!candidate || !round.canReview || !round.head))
      }
    />
  );
  const details = (current || expanded) && (
    <div className="space-y-2.5 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <div className="ml-auto w-fit max-w-[94%] px-3 py-2 rounded-2xl bg-hover text-[13px] whitespace-pre-wrap select-text">
        <WorkPrompt key={round.id} text={round.prompt} />
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <strong>{tr("第 ")}{index}{tr(" 轮")}</strong>
        <Phase round={round} />
        {round.revalidatedFrom && <span className="text-ink-secondary">{tr("本机复验")}</span>}
        {!current && <span className="text-ink-muted">{tr("仅对应当时的版本")}</span>}
        {current && pending && (
          <span className="text-ink-secondary">
            {candidate && round.head && round.canReview ? tr("改动只在副本中，原项目未更新") : tr("当前候选暂时无法核对")}
          </span>
        )}
        {current && inProgress && (
          <ActivityClock
            key={round.id}
            started={round.started}
            label={tr("本轮已过")}
            lastToolAt={round.phase === 'running' ? round.lastToolAt : undefined}
          />
        )}
        {(inProgress || round.continuity === 'unverified') && round.continuity && (
          <span className="text-ink-muted">{continuityName[round.continuity]}</span>
        )}
      </div>
      {round.message &&
        !(pending && [tr("已保留候选，请审阅或继续修改。"),tr("候选版本已保存，等待你审阅。")].includes(round.message)) &&
        !(inProgress && activity.at(-1) === round.message) && (
          <p role={current ? 'status' : undefined} className={phase === 'failed' ? 'text-err' : 'text-ink-secondary'}>
            {round.message}
          </p>
        )}
      {phase === 'interrupted' && <p className="text-warn">{tr("已找回工作记录，本轮不会自动重试。")}</p>}
      {!!round.guidance?.length && (
        <details className="rounded-xl bg-hover px-3 py-2">
          <summary className="cursor-pointer">
            {tr("本轮补充 · ")}{round.guidance.length}{tr(" 条")}
            {receipt && <span className="ml-2 text-warn">{receipts[receipt.status]}</span>}
          </summary>
          <ol className="mt-2 space-y-2">
            {round.guidance.map((item) => (
              <li key={item.id} className="border-t border-line pt-1">
                <span className={item.status === 'received' ? 'text-ok' : 'text-warn'}>{receipts[item.status]}</span>
                <time className="ml-2 text-ink-muted">{new Date(item.at).toLocaleTimeString()}</time>
                <p className="whitespace-pre-wrap select-text">{item.text}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
      {inProgress && !!activity.length && (
        <div role={current ? 'status' : undefined} className="border-l-2 border-line pl-3 space-y-1">
          {activity.at(-1)}
        </div>
      )}
      <div className="border border-line bg-surface rounded-xl px-3 py-2.5 space-y-2">
        {phase === 'checking' && (
          <div className="space-y-1">
            <p>
              {tr("成员已结束，应用检查中。")}
              {round.checkProgress?.candidateFiles !== undefined && (
                <>{tr("候选涉及 ")}{round.checkProgress.candidateFiles}{tr(" 个文件。")}</>
              )}
            </p>
            {round.checkProgress && <CheckActivity progress={round.checkProgress} />}
            <p className="text-ink-muted">{tr("本地检查不调用模型，可以切到其他会话。")}</p>
          </div>
        )}
        {!evidence.passed && checkSummary}
        {round.answer && (
          <ResultReply
            key={round.id}
            text={round.answer}
            prompt={round.prompt}
            author={(member || tr("成员")) + tr(" 留言")}
            restrictClaims={!published || !evidence.passed}
            verifiedCandidate={current && pending && candidate && round.canReview && !!round.head && evidence.passed}
            truncated={round.answerTruncated}
            complete={
              !files.length && !evidence.failed && !round.head && !['failed', 'interrupted', 'stopped'].includes(phase)
            }
          />
        )}
        {evidence.passed && checkSummary}
        <div className="flex gap-2 flex-wrap items-center empty:hidden">
          {inspect && evidence.failed && !!checks.length && (
            <Button size="sm" variant="primary" onClick={() => inspect('checks')}>
              {tr("查看失败原因")}
            </Button>
          )}
          {round.canReview && (
            <Button
              size="sm"
              variant={needsReview ? 'primary' : 'secondary'}
              onClick={() => (inspect ? inspect('changes') : review(round.id))}
            >
              <FileDiff size={14} />
              {published ? tr("查看已采纳改动") : inspect ? tr("审阅改动") : tr("查看差异与审阅")}
            </Button>
          )}
          {inspect && showPreview && preview && (
            <Button
              size="sm"
              variant={published && !evidence.failed ? 'primary' : 'secondary'}
              onClick={() => inspect('preview')}
            >
              {published ? tr("查看成果") : tr("预览效果")}
            </Button>
          )}
          {consult}
          {inspect && !evidence.failed && !!checks.length && (
            <Button size="sm" variant="ghost" onClick={() => inspect('checks')}>
              {tr("检查详情")}
            </Button>
          )}
        </div>
        <details
          className="group text-ink-secondary"
          onToggle={(e) => {
            if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
          }}
        >
          <summary className="flex items-center gap-1 cursor-pointer hover:text-ink">
            <ChevronRight size={13} className="group-open:rotate-90 shrink-0" />
            <span>{tr("查看详情 · 版本与检查记录 · ")}{files.length}{tr(" 个变更文件")}</span>
          </summary>
          <div className="mt-2 pt-2 border-t border-line space-y-2 select-text">
            {!current && <p>{tr("以下检查记录仅对应第 ")}{index}{tr(" 轮。")}</p>}
            {!current && <RecheckResults round={round} />}
            <div>{tr("运行号　")}{round.id}</div>
            {round.revalidatedFrom && <div>{tr("原记录　")}{round.revalidatedFrom}</div>}
            {round.taskId !== 'work' && <div>{tr("任务　")}{round.taskId}</div>}
            {round.continuity && <div>{continuityName[round.continuity]}</div>}
            <div>
              {tr("开始　")}{new Date(round.started).toLocaleString()}
              {round.ended ? tr(" · 结束　") + new Date(round.ended).toLocaleString() : ''}
            </div>
            {!inProgress && <p>{usage(round)}</p>}
            {round.approvedAt && <div>{tr("确认执行　")}{new Date(round.approvedAt).toLocaleString()}</div>}
            <div>{tr("起点　")}{round.from || tr("未记录")}</div>
            <div>{tr("本轮版本　")}{round.head || (inProgress ? tr("尚未生成") : tr("未记录"))}</div>
            {!!files.length && (
              <ul className="font-mono space-y-1">
                {files.map((file, i) => (
                  <li key={i}>{file}</li>
                ))}
              </ul>
            )}
            {checks.length ? (
              checks.map((check, i) => (
                <div key={i}>
                  <span
                    className={
                      (check.state === 'failed' ? 'text-err' : check.state === 'passed' ? 'text-ok' : 'text-warn') +
                      ' mr-2'
                    }
                  >
                    {checkName[check.state]}
                  </span>
                  {check.name}
                  {check.durationMs !== undefined && ' · ' + check.durationMs + ' ms'}
                  {check.detail && (
                    <pre className="bg-hover rounded-lg p-2 mt-1 whitespace-pre-wrap break-all max-h-48 overflow-auto">
                      {check.detail}
                    </pre>
                  )}
                </div>
              ))
            ) : (
              <p>{tr("暂无检查明细")}</p>
            )}
            {!!activity.length && (
              <ol className="list-decimal pl-5">
                {activity.map((label, i) => (
                  <li key={i}>{label}</li>
                ))}
              </ol>
            )}
          </div>
        </details>
      </div>
      {showPreview && (
        <div data-inline-candidate={published ? undefined : round.id} className="empty:hidden">
          <InlineResults key={round.phase} runId={round.id} onReady={setPreview} />
        </div>
      )}
      {inProgress && <p className="text-ink-muted text-[11px]">{usage(round)}</p>}
    </div>
  );
  if (current) return details;
  return (
    <details className="border-b border-line pb-2" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer flex items-center gap-1.5 py-1 text-ink-secondary hover:text-ink">
        <ChevronRight size={13} className={expanded ? 'shrink-0 rotate-90' : 'shrink-0'} />
        <span className="shrink-0">{tr("第 ")}{index}{tr(" 轮")}</span>
        <span className="truncate flex-1">{round.prompt}</span>
        <Phase round={round} />
      </summary>
      <div className="py-2">{details}</div>
    </details>
  );
}
