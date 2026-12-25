import { memo, useMemo, useState } from 'react';
import { RichText } from '../ui/RichText';
import { resultText, type ReplyContext, type checkEvidence } from './result';

export const ResultReply = memo(function ResultReply({
  text,
  author,
  restrictClaims,
  prompt,
  complete,
  truncated,
}: ReplyContext & {
  text: string;
  author: string;
  truncated?: boolean;
}) {
  const selected = useMemo(
    () => resultText(text, { restrictClaims, prompt, complete }),
    [text, restrictClaims, prompt, complete],
  );
  const [open, setOpen] = useState(false);
  const clipped = truncated === undefined && text.length === 600 && prompt !== undefined;
  return (
    <div className="min-w-0 select-text space-y-1 [overflow-wrap:anywhere]" data-result-reply="">
      {truncated && <p className="text-warn">回复已截断，只能查看本机保留的部分。</p>}
      {clipped && <p className="text-warn">旧版记录可能不完整，请核对实际检查结果。</p>}
      {text.includes('[已隐藏]') && <p className="text-warn">回复中的敏感内容已隐藏。</p>}
      {selected && (
        <div>
          <span className="text-ink-muted text-[11px]">
            {author}
            {restrictClaims && ' · 进度以应用记录为准'}
          </span>
          <RichText compact text={selected} />
        </div>
      )}
      {selected !== text && (
        <details onToggle={(e) => setOpen(e.currentTarget.open)} className="text-xs text-ink-secondary">
          <summary className="cursor-pointer hover:text-ink">
            {open ? '收起原始回复' : '展开原始回复'} · {author} · {text.length.toLocaleString()} 字符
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

const issueNames = { failed: '失败', existing: '已有问题', skipped: '跳过', passed: '通过' };
export function CheckSummary({ evidence }: { evidence: ReturnType<typeof checkEvidence> }) {
  const { count: n, problem, failed, passed, label } = evidence;
  const other = n.failed + n.skipped + n.existing - 1;
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-ink-secondary tabular-nums select-text">
      <span className={failed ? 'text-err' : passed ? 'text-ok' : 'text-warn'}>
        {passed ? n.passed + ' 项检查通过' : label}
      </span>
      {problem && (
        <span className={failed ? 'text-err' : 'text-warn'}>
          {issueNames[problem.state]} · {problem.name}
          {other > 0 && '，另有 ' + other + ' 项需核对'}
        </span>
      )}
      {!passed && !!n.passed && <span>通过 {n.passed} 项</span>}
      {!!n.failed && <span>失败 {n.failed} 项</span>}
      {!!n.skipped && <span>跳过 {n.skipped} 项</span>}
      {!!n.existing && <span>已有问题 {n.existing} 项</span>}
    </p>
  );
}
