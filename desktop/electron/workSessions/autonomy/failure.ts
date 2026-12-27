import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { uncertainStation } from '../../../../src/core/verification914/viewport.js';
import { objectId } from '../../../../src/core/review.js';
import { checkStatus, type Check } from '../../../../src/core/verification.js';
import type { WorkRound } from '../../../src/shared/workSessions.js';

type Assessment = {
  kind: 'passed' | 'unchecked' | 'repair' | 'handoff' | 'blocked';
  reason: string;
  signature: string;
};
export const noChange = '本轮没有新文件改动。已保留上次候选。';

function result(kind: Assessment['kind'], reason: string, keys: string[] = []): Assessment {
  // Neither a version change nor new timestamps constitute progress on the
  // same failure. The ledger gets an opaque key, never the tool output.
  const signature = createHash('sha256')
    .update(JSON.stringify([kind, reason, ...new Set(keys.sort())]))
    .digest('hex');
  return { kind, reason, signature };
}

const environment =
  /(?:验收超时|超时|取消|已拒绝|权限不足|未授权|未登录|请先登录|无法登录|额度|网络异常|缺少依赖|依赖缺失|环境故障|未安装|无法连接|环境变量|\b(?:ETIME(?:DOUT)?|EACCES|EPERM|ENOENT|ENOMEM|ENOSPC|ECONN\w+|ENET\w+|EADDRINUSE|ENOTFOUND|EAI_AGAIN|EMFILE|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|SIGKILL|SIGTERM|OOM|TS2307|TS2688|TS7016)\b|command not found|fetch failed|access denied|login required|not found in path|disk full|missing (?:dependency|dependencies|environment variable)|no such file or directory|no module named|cannot find (?:package|module)|failed to (?:resolve import|fetch|download)|could not (?:resolve|find)|permission denied|not permitted|unauthorized|authentication required|not (?:installed|logged in)|rate limit|network error|out of memory|timed? ?out|time ?limit exceeded|cancel(?:led|ed)|aborted|exit (?:12[67]|137|143)\b)/i;
const automaticGap = (c: Check) =>
  c.state === 'skipped' &&
  ((c.name === '功能验收' && c.detail === '没有可运行的项目检查，需人工核对完成标准') ||
    (c.name === '自动验收' && c.detail === '已关闭'));
// Missing evidence about an optional control is never a defect in itself.
// It may accompany a separate reproducible layout/asset failure. Still keep
// the skipped check in the receipt and never infer a complete pass from it.
const inconclusiveControl = (c: Check) =>
  (/^页面验收 · (曲目|音量|静音|搜索|筛选|收藏|主题|键盘|频道)$/.test(c.name) &&
    c.detail === '未能安全核实操作结果与还原。') ||
  (c.name === '页面验收 · 频道' && (c.detail === '未能安全核实频道切换与还原。' || c.detail === uncertainStation)) ||
  (c.name === '页面验收 · 播放' &&
    (c.detail === '未取得完整的播放、暂停与声音活动证据。' ||
     c.detail === '已观察到媒体时间推进并暂停，未核实声音活动。'));
const diagnostic = (c: Check) => stripVTControlCharacters((c.detail ?? '').slice(0, 3200));

export function problem(c: Check): string | undefined {
  const detail = diagnostic(c);
  if (environment.test(detail)) return;
  if (c.name === '文件完整性' || c.name === '静态入口与本地资源') {
    return detail.match(/JSON 格式无效|存在冲突标记|内容为空|缺少资源|JavaScript 语法错误|HTML 重复 ID/)?.[0];
  }
  if ((c.name === '新图原件' || c.name === '随附图片原件') && detail === '未在候选文件中找到本次要求的原图') return '缺少原图';
  if (/^页面验收 · (布局|资源|控制台|播放)$/.test(c.name)) {
    return detail.match(/横向溢出|图片加载失败|页面脚本错误|页面空白/)?.[0];
  }
  const code = detail.match(/\b(?:TS\d{4,5}|E\d{4})\b/i)?.[0];
  if (code) return code.toUpperCase();
  if (/\b(?:syntaxerror|indentationerror|parse error|unexpected token|syntax error)\b/i.test(detail)) return '语法错误';
  if (/\b(?:typeerror|referenceerror|valueerror|nameerror|attributeerror|keyerror)\b/i.test(detail))
    return '代码运行错误';
  if (
    /\b(?:assertionerror|assert(?:ion)? failed|expected .+ (?:to|but|received)|test(?:s)? failed|fail(?:ed)?\s+[\w./-]+\.[cm]?[jt]sx?|FAILED\s+[\w./-]+\.py|panicked at)\b/i.test(
      detail,
    ) ||
    /^\s*(?:FAIL(?:ED)?\s|\d+ failed\b|[×✗✕]\s)/im.test(detail)
  )
    return '测试失败';
  return;
}

function failureKey(c: Check, category: string) {
  const detail = diagnostic(c);
  const line = detail
    .split(/\r?\n/)
    .find((s) =>
      /^\s*(?:FAIL(?:ED)?\s|[×✗✕]\s)|\b(?:TS\d{4,5}|AssertionError|SyntaxError)\b|JSON 格式无效|存在冲突标记|内容为空|缺少资源|HTML 重复 ID/i.test(
        s,
      ),
    );
  const location = (line ?? '')
    .replace(/HTML 重复 ID · \d+ \/ \d+/, 'HTML 重复 ID')
    .toLowerCase()
    .replace(/[a-f0-9]{8,}/g, '#')
    .replace(/(?:[a-z]:)?[\\/](?:users|home|private|var|tmp)[\\/]\S+/gi, '#')
    .replace(/\d+(?:\.\d+)?\s*(?:ms|s|秒)?\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return JSON.stringify([c.name.slice(0, 180), category, location]);
}

// Classify only host-owned state and check receipts. Agent replies never
// supply permission to retry, change a worker or accept a delivery.
export function assessRound(round: WorkRound): Assessment {
  const blocked = (reason: string) => result('blocked', reason);
  if (
    !round.ended ||
    round.awaitingApproval ||
    round.phase === 'interrupted' ||
    round.phase === 'stopped' ||
    round.verification === 'cancelled'
  )
    return blocked('工作尚未正常结束，请核对原会话。');
  if (round.continuity === 'unverified' || round.guidance?.some((g) => g.status !== 'received'))
    return blocked('原生会话或补充内容未确认，请先核对回执。');
  if (
    round.phase === 'failed' &&
    round.message === noChange &&
    !round.head &&
    !round.checks.length &&
    !round.verification &&
    !round.files.length &&
    typeof round.answer === 'string' &&
    (round.continuity === 'new' || round.continuity === 'verified')
  )
    return result('handoff', '成员已返回，但没有新改动。可由已授权的其他成员接手。');
  if (
    round.phase !== 'pending' ||
    !round.head ||
    !objectId.test(round.head) ||
    !round.from ||
    !objectId.test(round.from) ||
    round.from === round.head ||
    round.canReview === false
  )
    return blocked('没有可核实的新候选，请检查执行情况。');
  const { checks, verification } = round;
  if (checks.some((c) => c.state === 'skipped' && !automaticGap(c) &&
      !(verification === 'failed' && inconclusiveControl(c))))
    return blocked('检查未执行或被拒绝，请核对环境和授权。');
  if (verification !== checkStatus(checks)) return blocked('验收记录与检查结果不一致。');
  if (verification === 'passed') return result('passed', '本轮候选的检查已通过。');
  if (verification === 'unverified') return result('unchecked', '缺少完整的自动验收结果，需要人工核对。');
  const keys: string[] = [];
  for (const c of checks) {
    if (c.state !== 'failed') continue;
    const category = problem(c);
    if (!category) return blocked('检查环境异常或失败原因不明确，请先核对。');
    keys.push(failureKey(c, category));
  }
  return keys.length ? result('repair', '候选存在可定位的代码或测试失败。', keys) : blocked('未找到可核实的失败项。');
}
