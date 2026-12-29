import { language, tr } from '../../i18n/index.js';
import { checkTitle } from '../../i18n/checks914.js';
import type { ChatMessage, Check, Delivery } from '../../shared/types.js';
import type { WorkRound } from '../../shared/workSessions.js';
import { caution, checkCounts, code, continues, excerpt } from './model.js';

export type Inspect = (tab: 'changes' | 'checks' | 'preview') => void;

// An unknown delivery is unsafe to repeat, even after a different reply succeeded.
export function guidanceIssue(items: WorkRound['guidance']) {
  return items?.find(item => item.status === 'unknown')
    ?? items?.find(item => item.status === 'sending')
    ?? items?.find(item => item.status === 'rejected');
}

// Only named host checks provide evidence about a particular interaction.
// A passing build, file scan or viewport check says nothing about clicks.
const interaction = /^页面验收 · (?:播放|频道|曲目|音量|静音|搜索|筛选|标签页|收藏|主题|键盘)$/;
function verificationScope(checks: Check[]) {
  const passed = new Set(checks.filter(c => c.state === 'passed').map(c => c.name));
  for (const check of checks) if (check.state !== 'passed') passed.delete(check.name);
  const steps = [...passed].filter(name => interaction.test(name)).map(name => {
    if (name === '页面验收 · 键盘') {
      return checks.some(c => c.name === name && c.detail?.startsWith('Tab ')) ? tr("仅 Tab 焦点") : tr("键盘抽查");
    }
    if (name === '页面验收 · 播放') return tr("播放暂停信号");
    return checkTitle(name).split(' · ').at(-1);
  });
  if (steps.length) return tr("交互抽查通过 · {0}", steps.join(language() === 'en' ? ', ' : '、'));
  if (passed.has('页面验收 · 布局')) return tr("已抽查页面布局，交互仍需核对。");
  if (passed.has('静态入口与本地资源')) return tr("静态资源检查通过，页面交互仍需核对。");
  if (passed.has('文件完整性') && passed.size === 1) return tr("仅文件完整性检查通过，功能仍需核对。");
}

// A saved aggregate cannot turn a missing, skipped or failed check into a pass.
export function checkEvidence(checks: Check[], status?: WorkRound['verification']) {
  const count = checkCounts(checks);
  const failed = status === 'failed' || count.failed > 0;
  const passed = status === 'passed' && !!count.passed && count.passed === checks.length;
  const problem = checks.find((c) => c.state === 'failed') ?? checks.find((c) => c.state !== 'passed');
  const label = failed
    ? tr("检查失败")
    : status === 'cancelled'
      ? tr("检查取消")
      : !checks.length
        ? tr("没有检查记录")
        : passed
          ? tr("检查通过")
          : tr("未完整验证");
  return { count, failed, passed, problem, label, scope: verificationScope(checks) };
}

export function deliveryImpact(d: Delivery, uncertain: boolean) {
  if (uncertain) return tr("采纳状态待核对");
  if (d.outcome === 'reverted') return d.recovery ? tr("仅撤销了恢复后的改动") : tr("已恢复本次改动前的文件");
  if (d.outcome === 'discarded') return tr("原项目未更新");
  if (d.outcome === 'pending') return d.published ? tr("采纳记录矛盾，请核对原项目") : tr("改动在候选版本，原项目未更新");
  if (d.published) return d.outcome === 'partial' ? tr("部分改动已更新到原项目") : tr("已更新项目");
  if (d.undoKey || d.recovery) return tr("原项目中已有改动，请核对文件");
  if (d.candidate || d.comparison) return tr("候选版本尚未交付");
  return d.verification.files.length ? tr("原项目可能已有改动，请核对工作目录") : tr("暂时无法确认原项目是否更新");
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
const publishedClaim =
  /已(?:经)?(?:应用|写入|采纳|生效|上线|发布|交付|合并)|原项目.{0,8}已(?:经)?更新|已(?:经)?更新(?:到|了)?原项目|\b(?:deployed|published|applied|merged)\b/i;
const successClaim =
  /(?:(?:都|全|全部|均|已|检查|测试|验收|构建)通过|通过(?:了)?(?:[。！.!]|$))|全绿|成功|完成|无误|均正常|一切正常|没问题|\b(?:pass(?:ed)?|succeeded|successful|completed?|all green|done)\b/i;
export interface ReplyContext {
  // Never use an author's assertion as the source for host state.
  restrictClaims: boolean;
  verifiedCandidate?: boolean;
  prompt?: string;
  complete?: boolean;
}

// Display-only projection. Preserve complete sentences; avoid slicing prose mid-condition.
// A disputed claim is kept in the selectable original, outside the host verdict.
export function resultText(text: string, { restrictClaims, prompt, complete, verifiedCandidate }: ReplyContext) {
  if (complete || code.test(text) || (prompt && fullRequest.test(prompt))) return text;
  const source = excerpt(text) ?? text;
  const result: string[] = [];
  let protect = false;
  let edited = false;
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || protect) {
      result.push(line);
      if (line.trim()) protect = continues(line);
      continue;
    }
    if (technical.test(line) && !caution(line)) {
      edited = true;
      continue;
    }
    // Remove only a standalone assertion, never its adjoining caveat or condition.
    const visible = restrictClaims
      ? line
          .split(/(?<=[。！？]|\.\s)/)
          .filter(
            (sentence) =>
              caution(sentence) ||
              (!publishedClaim.test(sentence) && (verifiedCandidate || !successClaim.test(sentence))),
          )
          .join('')
      : line;
    if (visible !== line) edited = true;
    if (visible) result.push(visible);
    protect = continues(visible);
  }
  return edited ? result.join('\n').trim() : source;
}
