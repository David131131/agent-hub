import { tr } from '../i18n/index.js';
import { checkDetail, checkTitle } from '../i18n/checks914.js';
import { CheckSummary, ResultReply, VersionStamp } from './briefs/Report';
import { checkEvidence, deliveryImpact, pairedReview, type Inspect } from './briefs/result';
import { agentShortName } from '../shared/routing';
import { useReviewRecovery } from './useReviewRecovery';
import { ReviewDialog } from './ReviewDialog';
import { Button } from './ui/Button';
import { AlertCircle, CheckCircle2, ChevronDown, FileDiff, FolderOpen, RotateCcw, Trash2 } from 'lucide-react';
import { createContext, useContext, useState } from 'react';
import { BrowserReport } from './checks';
import type { DeliverablesProps } from '../shared/artifacts';
import { InlineResults } from './deliverables/InlineResults';
import { ViewResults } from './ResultsGallery';
import type { ChatMessage, Check, Delivery } from '../shared/types';

export const CheckFeedback = createContext<Pick<DeliverablesProps, 'dir' | 'client' | 'onFeedback'> | undefined>(
  undefined,
);

const outcome = {
  get completed() { return tr("执行完成"); },
  get partial() { return tr("部分完成"); },
  get failed() { return tr("执行失败"); },
  get cancelled() { return tr("已取消"); },
  get interrupted() { return tr("运行中断"); },
  get pending() { return tr("待审阅"); },
  get discarded() { return tr("已丢弃"); },
  get reverted() { return tr("已撤销"); },
};
const states = { get passed() { return tr("通过"); }, get failed() { return tr("失败"); }, get existing() { return tr("已有问题"); }, get skipped() { return tr("未验证"); } };

function Checks({ checks }: { checks: Check[] }) {
  return checks.map((c, i) => (
    <details key={i} className="group border-b border-line last:border-0 py-2">
      <summary className="flex items-center gap-2 cursor-pointer">
        <span className={c.state === 'passed' ? 'text-ok' : c.state === 'failed' ? 'text-err' : 'text-warn'}>
          {states[c.state]}
        </span>
        <span className="text-ink-secondary font-mono truncate flex-1" title={checkTitle(c.name)}>
          {checkTitle(c.name)}
        </span>
        {c.durationMs !== undefined && (
          <span className="text-ink-muted tabular-nums">{(c.durationMs / 1000).toFixed(1)}s</span>
        )}
        <ChevronDown className="w-3.5 h-3.5 text-ink-muted group-open:rotate-180" />
      </summary>
      <pre className="text-[11px] whitespace-pre-wrap break-all bg-hover p-2 rounded-lg select-text">{checkDetail(c)}</pre>
    </details>
  ));
}

export function DeliveryReport({
  delivery: d,
  runId,
  onChanged,
  inline,
  summary,
  onInspect,
  unconfirmedWork,
}: {
  delivery: Delivery;
  runId?: string;
  onChanged?: () => void;
  inline?: boolean;
  summary?: ChatMessage;
  onInspect?: Inspect;
  unconfirmedWork?: boolean;
}) {
  const review = useContext(CheckFeedback);
  const [hasPreview, setHasPreview] = useState(false);
  const [openError, setOpenError] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = d.outcome === 'pending';
  const { recovery, recheck } = useReviewRecovery(runId, !!d.comparison && (pending || d.published));
  const restore = recovery?.actions.includes('undo');
  const partialUndo = !!d.recovery && !!d.undoKey;
  const undoKey = d.undoKey ?? d.comparison?.head;
  const canUndo =
    (d.published || !!d.undoKey) &&
    !['pending', 'discarded', 'reverted'].includes(d.outcome) &&
    d.verification.files.length > 0;
  const reverse = async () => {
    if (!runId || !undoKey || busy) return;
    setBusy(true);
    setOpenError('');
    try {
      if (await window.agentHub!.decideReview!(runId, undoKey, pending && !restore ? 'discard' : 'undo')) onChanged?.();
    } catch (e) {
      recheck();
      setOpenError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const v = d.verification;
  const evidence = checkEvidence(v.checks, v.status);
  const author = pairedReview(runId, summary);
  const failed = evidence.failed || d.outcome === 'failed' || !!d.error;
  const incomplete = d.outcome === 'partial' || !!d.comparison?.incomplete || !!d.reviewTaskIds?.length;
  const applied = d.published && d.outcome === 'completed' && !failed && !recovery && !incomplete;
  const ok = applied && evidence.passed && !d.cleanupWarning;
  const tone = failed ? 'text-err' : ok ? 'text-ok' : 'text-warn';
  const Icon = ok ? CheckCircle2 : AlertCircle;
  const inspect = runId ? onInspect : undefined;
  const preview = !recovery && (pending || applied || d.outcome === 'partial') && (hasPreview || !!v.files.length);
  const disputed = pending && (d.published || !d.comparison?.head);
  const historical = !!unconfirmedWork && pending && !recovery;
  const priority = historical || !!recovery || failed || !!d.reviewTaskIds?.length || disputed;
  const checkSummary = <CheckSummary evidence={evidence} historical={historical || d.outcome === 'reverted' || d.outcome === 'discarded'} />;
  const reviewAction =
    d.comparison && runId && d.outcome !== 'discarded' && (inspect || window.agentHub?.changeList) ? (
      <Button
        variant={pending && !priority ? 'primary' : 'secondary'}
        size="sm"
        disabled={busy}
        onClick={() => {
          setOpenError('');
          if (inspect) inspect('changes');
          else setShowDiff(true);
        }}
      >
        <FileDiff size={14} />
        {pending && !disputed && !historical ? tr("审阅改动") : tr("查看改动")}
      </Button>
    ) : null;
  const checksAction =
    inspect && v.checks.length ? (
      <Button size="sm" variant={evidence.failed && !recovery ? 'primary' : 'ghost'} onClick={() => inspect('checks')}>
        {evidence.failed ? tr("查看失败原因") : tr("检查详情")}
      </Button>
    ) : null;
  return (
    <section className="surface-card rounded-xl p-4 space-y-2 text-[12px] leading-relaxed min-w-0 [overflow-wrap:anywhere]">
      {d.localReport===true && !author && <p className="text-xs text-ink-muted">{tr("本机验收报告 · 已省去一次模型总结")}</p>}
      <div className="flex items-center gap-x-2 gap-y-1 flex-wrap select-text">
        <Icon aria-hidden className={`w-4 h-4 ${tone}`} />
        <b className="text-[13px] text-ink">
          {recovery
            ? tr("需要核对")
            : evidence.failed && (d.outcome === 'completed' || pending)
              ? tr("验收失败")
              : pending && incomplete
                ? tr("部分完成")
                : historical ? tr("历史工作记录") : outcome[d.outcome]}
        </b>
        {(d.comparison || pending || d.published) && <VersionStamp head={d.comparison?.head} />}
        <span className="text-ink-secondary">{historical ? tr("无法确认这是最新版本。可对照改动，请回到原工作会话核对。") : deliveryImpact(d, !!recovery)}</span>
      </div>
      {recovery && (
        <div role="status" className="text-warn break-words">
          {recovery.reason}
          <button className="ml-2 underline" disabled={busy} onClick={recheck}>
            {tr("重新核对")}
          </button>
        </div>
      )}
      {!!d.reviewTaskIds?.length && (
        <p role="alert" className="text-warn">
          {tr("待复核任务 ")}{d.reviewTaskIds.join('、')}{tr("。合并后未能确认这些改动，请核对保留的任务分支。")}
        </p>
      )}
      {d.recovery && (
        <details className="text-ink-secondary break-all">
          <summary className="cursor-pointer">
            {tr("中断前记录了 ")}{d.recovery.beforeFiles.length === 1 ? tr("1 个文件，") : d.recovery.beforeFiles.length + tr(" 个文件，")}{d.recovery.incomplete && tr("旧记录不完整，请手动复核。")}
            {partialUndo ? tr("仅可撤销恢复后的 ") + (d.recovery.undoFiles.length === 1 ? tr("1 个文件。") : d.recovery.undoFiles.length + tr(" 个文件。")) : tr("请核对中断前后的改动。")}
          </summary>
          <p>{tr("中断前 · ")}{d.recovery.beforeFiles.join('、') || tr("无记录")}</p>
          <p>{tr("恢复后 · ")}{d.recovery.undoFiles.join('、') || tr("无记录")}</p>
        </details>
      )}
      {canUndo && !undoKey && <p className="text-warn">{tr("没有完整恢复点，无法安全撤销。")}</p>}
      {d.error && (
        <div role="alert" className="text-err break-words select-text">
          {d.error}
        </div>
      )}
      {d.cleanupWarning && (
        <div role="alert" className="text-warn break-all select-text">
          {d.cleanupWarning}
        </div>
      )}
      {v.repairs.some((r) => !!r.error) && <p className="text-warn">{tr("有自动修复未成功，请核对修复记录。")}</p>}
      {d.comparison?.incomplete && <p className="text-warn">{tr("部分任务未完成，请核对可交付的改动。")}</p>}
      {!evidence.passed && checkSummary}
      {author && (
        <ResultReply
          key={author.id}
          text={author.content}
          author={author.reviewer ? agentShortName(author.reviewer) + tr(" 总结") : tr("成员总结")}
          restrictClaims={!ok}
          verifiedCandidate={pending && !priority && !incomplete && evidence.passed}
        />
      )}
      {evidence.passed && checkSummary}
      <div className="flex gap-2 flex-wrap items-center">
        {evidence.failed && checksAction}
        {pending && reviewAction}
        {inspect && preview ? (
          <Button size="sm" variant={applied && !priority ? 'primary' : 'secondary'} onClick={() => inspect('preview')}>
            {pending && hasPreview ? tr("预览效果") : tr("查看成果")}
          </Button>
        ) : (
          !inspect && !hasPreview && <ViewResults runId={runId} delivery={d} />
        )}
        {!pending && reviewAction}
        {!evidence.failed && checksAction}
        {(canUndo || (pending && (!d.published || restore))) &&
          (!recovery || restore || recovery.actions.includes('discard')) &&
          runId &&
          undoKey &&
          window.agentHub?.decideReview && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reverse()}>
              {pending && !restore ? <Trash2 size={14} /> : <RotateCcw size={14} />}
              {busy
                ? tr("等待确认…")
                : restore
                  ? tr("恢复原文件")
                  : pending
                    ? tr("丢弃本次改动")
                    : partialUndo
                      ? tr("撤销恢复后的改动")
                      : tr("撤销本次改动")}
            </Button>
          )}
      </div>
      {inline && runId && (
        <div className={hasPreview ? 'pt-4' : 'empty:hidden'}>
          <InlineResults runId={runId} delivery={d} onReady={setHasPreview} />
        </div>
      )}
      {review && runId && v.checks.some((c) => c.name.startsWith('网页验收 · ')) && (
        <BrowserReport source={{ dir: review.dir, runId }} client={review.client} onFeedback={review.onFeedback} />
      )}
      {showDiff && runId && (
        <ReviewDialog
          id={runId}
          unconfirmedWork={unconfirmedWork}
          delivery={d}
          close={() => {
            setShowDiff(false);
            recheck();
          }}
          onChanged={onChanged}
        />
      )}

      {openError && (
        <div role="alert" className="text-err">
          {openError}
        </div>
      )}

      <details className="text-ink-secondary">
        <summary className="cursor-pointer hover:text-ink">
          {tr("查看详情 · ")}{v.files.length === 1 ? tr("1 个文件") : v.files.length ? v.files.length + tr(" 个文件") : tr("未记录文件改动")}
          {tr(" · 检查记录 ")}{v.checks.length === 1 ? tr("1 项") : v.checks.length + tr(" 项")}
        </summary>
        <div className="mt-2 space-y-2 border-t border-line pt-2 select-text">
          {runId && <p>{tr("运行号　")}{runId}</p>}
          {d.comparison && (
            <p>
              {tr("起点 ")}{d.comparison.base}{tr(" · 版本 ")}{d.comparison.head}
            </p>
          )}
          <div className="flex gap-3 text-ink-muted items-center flex-wrap tabular-nums">
            {v.added !== undefined && (
              <span className="font-mono">
                <span className="text-ok">+{v.added}</span> <span className="text-err">−{v.removed}</span>
              </span>
            )}
            {v.repairs.length > 0 && <span>{tr("自动修复 ")}{v.repairs.length}{tr(" 轮")}</span>}
          </div>

          {d.candidateDir && (
            <button
              className="flex items-center gap-2 text-ink-secondary hover:text-ink cursor-pointer"
              title={d.candidateDir}
              onClick={() => {
                setOpenError('');
                void window.agentHub?.openPath(d.candidateDir!).catch((e) => setOpenError(e.message));
              }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              {tr("打开候选目录 · ")}{d.candidate}
            </button>
          )}

          {!!v.checks.length && <Checks checks={v.checks} />}
          {!!v.repairs.length && (
            <details open={v.repairs.some((r) => !!r.error)} className="space-y-1 text-ink-secondary">
              <summary className="cursor-pointer">{tr("自动修复记录")}</summary>
              {v.repairs.map((r, i) => (
                <div className="break-all" key={i}>
                  {tr("第 ")}{i + 1}{tr(" 轮 · ")}{agentShortName(r.agent)} · {r.errors.join('、')} {r.error}
                </div>
              ))}
            </details>
          )}
          {!!v.baseline.length && (
            <details>
              <summary className="text-ink-muted cursor-pointer">{tr("修改前的检查结果")}</summary>
              <Checks checks={v.baseline} />
            </details>
          )}
          {!!v.files.length && (
            <details>
              <summary className="text-ink-muted cursor-pointer">{tr("文件清单")}</summary>
              <pre className="font-mono text-[11px] text-ink-secondary whitespace-pre-wrap break-all select-text">
                {v.files.join('\n')}
              </pre>
            </details>
          )}
        </div>
      </details>
    </section>
  );
}
