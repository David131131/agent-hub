import { EvidenceBrief } from './briefs/Brief';
import { deliveryNext } from './briefs/model';
import { agentShortName } from '../shared/routing';
import { useReviewRecovery } from './useReviewRecovery';
import { ReviewDialog } from './ReviewDialog';
import { Button } from './ui/Button';
import { FileDiff, RotateCcw, Trash2 } from 'lucide-react';
import { createContext, useContext, useState } from 'react';
import { BrowserReport } from './checks';
import type { DeliverablesProps } from '../shared/artifacts';

export const CheckFeedback = createContext<Pick<DeliverablesProps, 'dir' | 'client' | 'onFeedback'> | undefined>(undefined);
import { AlertCircle, CheckCircle2, ChevronDown, FolderOpen } from 'lucide-react';
import { InlineResults } from './deliverables/InlineResults';
import { ViewResults } from './ResultsGallery';
import type { Check, Delivery } from '../shared/types';

const outcome = {
  completed: '执行完成',
  partial: '部分完成',
  failed: '执行失败',
  cancelled: '已取消',
  interrupted: '运行中断',
  pending: '待审阅',
  discarded: '已丢弃',
  reverted: '已撤销',
};
const status = { passed: '检查通过', failed: '验收失败', unverified: '未完整验证', cancelled: '验收取消' };
const states = { passed: '通过', failed: '失败', existing: '已有问题', skipped: '未验证' };

function Checks({ checks }: { checks: Check[] }) {
  return checks.map((c, i) => (
    <details key={i} className="group border-b border-line last:border-0 py-2">
      <summary className="flex items-center gap-2 cursor-pointer">
        <span className={c.state === 'passed' ? 'text-ok' : c.state === 'failed' ? 'text-err' : 'text-warn'}>
          {states[c.state]}
        </span>
        <span className="text-ink-secondary font-mono truncate flex-1" title={c.name}>
          {c.name}
        </span>
        {c.durationMs !== undefined && (
          <span className="text-ink-muted tabular-nums">{(c.durationMs / 1000).toFixed(1)}s</span>
        )}
        <ChevronDown className="w-3.5 h-3.5 text-ink-muted group-open:rotate-180" />
      </summary>
      <pre className="text-[11px] whitespace-pre-wrap break-all bg-hover p-2 rounded-lg select-text">{c.detail}</pre>
    </details>
  ));
}

export function DeliveryReport({
  delivery: d,
  runId,
  onChanged,
  inline,
}: {
  delivery: Delivery;
  runId?: string;
  onChanged?: () => void;
  inline?: boolean;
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
  const ok = d.outcome === 'completed' && v.status === 'passed';
  const tone = ok ? 'text-ok' : d.outcome === 'failed' ? 'text-err' : 'text-warn';
  const Icon = ok ? CheckCircle2 : AlertCircle;
  const reviewAction =
    d.comparison && runId && d.outcome !== 'discarded' && window.agentHub?.changeList ? (
      <Button
        variant={pending ? 'primary' : 'secondary'}
        size="sm"
        disabled={busy}
        onClick={() => {
          setOpenError('');
          setShowDiff(true);
        }}
      >
        <FileDiff size={14} />
        {pending ? '审阅改动' : '查看改动'}
      </Button>
    ) : null;
  return (
    <section className="surface-card rounded-xl p-4 space-y-2 text-[12px] min-w-0">
      <div className="flex items-center gap-2 flex-wrap">
        <Icon className={`w-4 h-4 ${tone}`} />
        <b className="text-[13px] text-ink">
          {outcome[d.outcome]} · {status[v.status]}
        </b>
        {pending && reviewAction}
        {!hasPreview && <ViewResults runId={runId} delivery={d} />}
        {!pending && reviewAction}
        {(canUndo || pending) &&
          (!recovery || restore || recovery.actions.includes('discard')) &&
          runId &&
          undoKey &&
          window.agentHub?.decideReview && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reverse()}>
              {pending && !restore ? <Trash2 size={14} /> : <RotateCcw size={14} />}
              {busy
                ? '等待确认…'
                : restore
                  ? '恢复原文件'
                  : pending
                    ? '丢弃本次改动'
                    : partialUndo
                      ? '撤销恢复后的改动'
                      : '撤销本次改动'}
            </Button>
          )}
        <span className="ml-auto text-ink-muted">
          {recovery
            ? '采纳状态待核对'
            : pending
              ? v.status==='passed' && !d.comparison?.incomplete ? '等待你采纳' : '候选待核对'
              : d.outcome === 'discarded'
                ? '原项目未更新'
                : d.outcome === 'reverted'
                  ? d.recovery
                    ? '已撤销恢复后的改动'
                    : '已恢复至执行前'
                  : d.published
                    ? '已更新项目'
                    : d.candidate
                      ? '候选版本未交付'
                      : '请检查工作目录'}
        </span>
      </div>
      {recovery && (
        <div role="status" className="text-warn break-words">
          {recovery.reason}
          <button className="ml-2 underline" disabled={busy} onClick={recheck}>
            重新核对
          </button>
        </div>
      )}
      {!!d.reviewTaskIds?.length && (
        <p role="alert" className="text-warn">
          待复核任务 {d.reviewTaskIds.join('、')}。合并后未能确认这些改动，请核对保留的任务分支。
        </p>
      )}
      {d.recovery && (
        <details className="text-ink-secondary break-all">
          <summary className="cursor-pointer">
            中断前记录了 {d.recovery.beforeFiles.length} 个文件，{d.recovery.incomplete && '旧记录不完整，请手动复核。'}
            {partialUndo ? '仅可撤销恢复后的 ' + d.recovery.undoFiles.length + ' 个文件。' : '请核对中断前后的改动。'}
          </summary>
          <p>中断前 · {d.recovery.beforeFiles.join('、') || '无记录'}</p>
          <p>恢复后 · {d.recovery.undoFiles.join('、') || '无记录'}</p>
        </details>
      )}
      <div className="flex gap-3 text-ink-muted items-center flex-wrap tabular-nums">
        {canUndo && !undoKey && !d.cleanupWarning && <span className="text-warn">没有完整恢复点，无法安全撤销。</span>}
        {d.comparison?.head && <code title={d.comparison.head}>版本 {d.comparison.head.slice(0,10)}</code>}
        <span>{v.files.length ? '改动 ' + v.files.length + ' 个文件' : '未记录文件改动'}</span>
        {v.added !== undefined && (
          <span className="font-mono">
            <span className="text-ok">+{v.added}</span> <span className="text-err">−{v.removed}</span>
          </span>
        )}
        {v.repairs.length > 0 && <span>自动修复 {v.repairs.length} 轮</span>}
      </div>
      {d.error && <div role="alert" className="text-err break-words select-text">{d.error}</div>}
      {d.cleanupWarning && <div role="alert" className="text-warn break-all select-text">{d.cleanupWarning}</div>}
      <EvidenceBrief files={v.files} checks={v.checks} next={recovery ? undefined : deliveryNext(d)}/>
      {inline && runId && <InlineResults runId={runId} delivery={d} onReady={setHasPreview}/>}
      {!recovery && pending && d.comparison && (
        <p className="text-ink-secondary">
          {d.comparison.incomplete ? '部分任务未完成，请检查可交付的改动。' : '采纳或丢弃前，候选版本会保存在本机。'}
        </p>
      )}
      {review && runId && v.checks.some(c => c.name.startsWith('网页验收 · ')) &&
        <BrowserReport source={{dir:review.dir, runId}} client={review.client} onFeedback={review.onFeedback}/>}
      {showDiff && runId && (
        <ReviewDialog
          id={runId}
          delivery={d}
          close={() => {
            setShowDiff(false);
            recheck();
          }}
          onChanged={onChanged}
        />
      )}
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
          打开候选目录 · {d.candidate}
        </button>
      )}
      {openError && (
        <div role="alert" className="text-err">
          {openError}
        </div>
      )}
      {!!v.checks.length && (
        <details open={v.status==='failed'}>
          <summary className="cursor-pointer text-ink-secondary">检查记录 · {v.checks.length} 项</summary>
          <Checks checks={v.checks} />
        </details>
      )}
      {!!v.repairs.length && (
        <details open={v.repairs.some(r=>!!r.error)} className="space-y-1 text-ink-secondary">
          <summary className="cursor-pointer">自动修复记录</summary>
          {v.repairs.map((r, i) => (
            <div className="break-all" key={i}>
              第 {i + 1} 轮 · {agentShortName(r.agent)} · {r.errors.join('、')} {r.error}
            </div>
          ))}
        </details>
      )}
      {!!v.baseline.length && (
        <details>
          <summary className="text-ink-muted cursor-pointer">修改前的检查结果</summary>
          <Checks checks={v.baseline} />
        </details>
      )}
      {!!v.files.length && (
        <details>
          <summary className="text-ink-muted cursor-pointer">文件清单</summary>
          {d.comparison && <p className="break-all select-text">起点 {d.comparison.base} · 版本 {d.comparison.head}</p>}
          <pre className="font-mono text-[11px] text-ink-secondary whitespace-pre-wrap break-all select-text">
            {v.files.join('\n')}
          </pre>
        </details>
      )}
    </section>
  );
}
