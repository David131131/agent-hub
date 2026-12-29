import { tr } from '../../i18n/index.js';
import { checkTitle } from '../../i18n/checks914.js';
import { memo, useMemo, useState } from 'react';
import { RichText } from '../ui/RichText';
import { resultText, type ReplyContext, type checkEvidence } from './result';

export const ResultReply = memo(function ResultReply({
  text,
  author,
  restrictClaims,
  verifiedCandidate,
  prompt,
  complete,
  truncated,
}: ReplyContext & {
  text: string;
  author: string;
  truncated?: boolean;
}) {
  const selected = useMemo(
    () => resultText(text, { restrictClaims, prompt, complete, verifiedCandidate }),
    [text, restrictClaims, prompt, complete, verifiedCandidate],
  );
  const [open, setOpen] = useState(false);
  const folded = selected !== text;
  const clipped = truncated === undefined && text.length === 600 && prompt !== undefined;
  return (
    <div className="min-w-0 select-text space-y-1 [overflow-wrap:anywhere]" data-result-reply="">
      {truncated && <p className="text-warn">{tr("回复已截断，只能查看本机保留的部分。")}</p>}
      {clipped && <p className="text-warn">{tr("旧版记录可能不完整，请核对实际检查结果。")}</p>}
      {text.includes('[已隐藏]') && <p className="text-warn">{tr("回复中的敏感内容已隐藏。")}</p>}
      {selected && (!folded || !open) && (
        <div>
          <span className="text-ink-muted text-[11px]">
            {author}
            {restrictClaims && !verifiedCandidate && selected === text && tr(" · 进度以应用记录为准")}
          </span>
          <RichText compact text={selected} />
        </div>
      )}
      {folded && (
        <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="text-xs text-ink-secondary">
          <summary className="cursor-pointer hover:text-ink">
            {open ? tr("收起原始回复") : tr("展开原始回复")}
            {(!selected || open) && ' · ' + author}
            {open && restrictClaims && tr(" · 进度以应用记录为准")}
          </summary>
          {open && (
            <div className="mt-2 select-text" data-original-reply="">
              <RichText text={text} />
            </div>
          )}
        </details>
      )}
    </div>
  );
});

export function VersionStamp({ head }: { head?: string }) {
  return head
    ? <code data-version-stamp="" title={tr("版本 {0}", head)} className="truncate max-w-[12ch] text-[11px] text-ink-secondary">
        {head.slice(0, 8)}
      </code>
    : <span className="text-ink-muted">{tr("未记录版本")}</span>;
}

const issueNames = { get failed() { return tr("失败"); }, get existing() { return tr("已有问题"); }, get skipped() { return tr("跳过"); }, get passed() { return tr("通过"); } };
export function CheckSummary({
  evidence,
  historical,
  blocked,
}: {
  evidence: ReturnType<typeof checkEvidence>;
  historical?: boolean;
  blocked?: boolean;
}) {
  const { count: n, problem, failed, passed, label } = evidence;
  const other = n.failed + n.skipped + n.existing - 1;
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 text-xs text-ink-secondary tabular-nums select-text [overflow-wrap:anywhere]">
      {historical && <span>{tr("当时的记录")}</span>}
      <span className={failed ? 'text-err' : historical ? 'text-ink-secondary' : passed ? 'text-ok' : 'text-warn'}>
        {passed ? n.passed === 1 ? tr("1 项检查通过") : n.passed + tr(" 项检查通过") : label}
        {blocked && tr("，当前版本不能采纳")}
      </span>
      {problem && (
        <span className={failed ? 'text-err' : 'text-warn'}>
          {problem.state === 'failed' ? '' : issueNames[problem.state] + ' · '}
          {checkTitle(problem.name)}
          {other > 0 && (other === 1 ? tr("，另有 1 项需核对") : tr("，另有 ") + other + tr(" 项需核对"))}
        </span>
      )}
      {!passed && !!n.passed && <span>{n.passed === 1 ? tr("1 项检查通过") : tr("通过 ") + n.passed + tr(" 项")}</span>}
      {evidence.scope && <span data-check-scope="">{evidence.scope}</span>}
    </p>
  );
}
