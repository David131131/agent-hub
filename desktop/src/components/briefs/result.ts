import type { ChatMessage, Check, Delivery } from '../../shared/types.js';
import type { WorkRound } from '../../shared/workSessions.js';
import { caution, checkCounts, code, excerpt } from './model.js';

export type Inspect = (tab: 'changes' | 'checks' | 'preview') => void;

// A saved aggregate cannot turn a missing, skipped or failed check into a pass.
export function checkEvidence(checks: Check[], status?: WorkRound['verification']) {
  const count = checkCounts(checks);
  const failed = status === 'failed' || count.failed > 0;
  const passed = status === 'passed' && !!count.passed && count.passed === checks.length;
  const problem = checks.find((c) => c.state === 'failed') ?? checks.find((c) => c.state !== 'passed');
  const label = failed
    ? '检查失败'
    : status === 'cancelled'
      ? '检查取消'
      : !checks.length
        ? '没有检查记录'
        : passed
          ? '检查通过'
          : '未完整验证';
  return { count, failed, passed, problem, label };
}

export function deliveryImpact(d: Delivery, uncertain: boolean) {
  if (uncertain) return '采纳状态待核对';
  if (d.outcome === 'reverted') return d.recovery ? '仅撤销了恢复后的改动' : '已撤销本次改动';
  if (d.outcome === 'discarded') return '已丢弃，原项目未更新';
  if (d.outcome === 'pending') return d.published ? '采纳记录矛盾，请核对原项目' : '改动在候选版本，原项目未更新';
  if (d.published) return d.outcome === 'partial' ? '部分改动已更新到原项目' : '已更新项目';
  if (d.undoKey || d.recovery) return '原项目中已有改动，请核对文件';
  if (d.candidate || d.comparison) return '候选版本尚未交付';
  return d.verification.files.length ? '原项目可能已有改动，请核对工作目录' : '暂时无法确认原项目是否更新';
}

export function pairedReview(runId?: string, summary?: ChatMessage) {
  if (
    runId &&
    summary?.role === 'review' &&
    summary.runId === runId &&
    !summary.assistance &&
    !summary.isError &&
    !summary.delivery &&
    summary.content.trim()
  )
    return summary;
}

const fullRequest =
  /详(?:细|尽)|逐(?:项|行|条|步)|完整|全文|原文|解释|教程|比较|对比|示例代码|给.{0,8}代码|\b(?:detail(?:ed)?|explain|full|complete|compare|step by step)\b/i;
const technical =
  /^(?:[-*]\s*)?(?:改动的文件|修改文件|文件清单|检查命令|测试命令|交接约定|版本号?|commit|files?|commands?)[：:]|^(?:[-*]\s*)?(?:npm |pnpm |yarn |git |[\w.-]+\/[\w./-]+\.\w+)/i;
const claim =
  /通过|全绿|成功|完成|无(?:误|问题)|均正常|一切正常|没问题|已(?:经)?(?:更新|应用|写入|采纳|生效|上线|发布|交付|合并)|\b(?:pass(?:ed)?|succeeded|successful|completed?|deployed|published|applied|all green|done)\b/i;
const qualifier =
  /[：:，,、]$|前提|条件|除非|只有|如果|否则|依赖于|仍需|还需|只在|但|尚待|须先|\b(?:unless|if|except|however|but|only when)\b/i;

export interface ReplyContext {
  // Never use an author's assertion as the source for host state.
  restrictClaims: boolean;
  prompt?: string;
  complete?: boolean;
}

// Display-only projection. Preserve complete lines; avoid slicing prose mid-condition.
// A disputed claim is kept in the selectable original, outside the host verdict.
export function resultText(text: string, { restrictClaims, prompt, complete }: ReplyContext) {
  if (complete || code.test(text) || (prompt && fullRequest.test(prompt))) return text;
  const source = excerpt(text) ?? text;
  const lines = source.split(/\r?\n/);
  const result: string[] = [];
  let protect = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    const notice = protect || caution(line);
    protect = qualifier.test(line);
    if (!notice && (technical.test(line) || (restrictClaims && claim.test(line)))) continue;
    result.push(line);
  }
  return result.join('\n');
}
