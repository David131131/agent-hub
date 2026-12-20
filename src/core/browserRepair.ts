import { stripVTControlCharacters } from 'node:util';
import { privateText } from './memory.js';
import { isQuotaOrRateLimitError } from './quota.js';
import type { Check } from './verification.js';

const hidden = '已隐藏敏感内容，请人工复核。';
const truncated = '…（已截断）';
const needsPerson =
  /登录|登陆|认证|验证码|密码|密钥|令牌|敏感|授权|权限|接管|人工|手动|(?:需要?|请|等待|用户)(?:用户)?(?:确认|操作|协助)|支付|付款|转账|真实数据|已拒绝|已取消|验收超时|已截断|已隐藏|\b(?:401|403|forbidden|unauthori[sz]ed|auth(?:entication|ori[sz]ation)?|(?:log|sign)[ -]?in|password|captcha|otp|2fa|mfa|manual|takeover|human verification|requires? approval|sensitive|payment|checkout|permission denied|cancelled)\b/i;
const credentials =
  /\b(?:bearer|basic)\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[\w.-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:authorization|passwd|password|token|secret|cookie|api[ _-]?key|credential|session[ _-]?id|验证码|密钥|令牌|口令|密码|凭据|私钥)["']?\s*[:=]\s*\S/i;

// Feed diagnostics to this filter before logging, persisting or including them
// in a repair prompt. A whole credential-bearing message is withheld, including
// continuations such as a multiline key or additional cookies.
export function safeBrowserDetail(detail: string): string {
  if (detail.length > 4096) return '输出过长，请人工复核。';
  const text = stripVTControlCharacters(detail.normalize('NFKC'))
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (privateText(text) || credentials.test(text) || /AGENT_HUB_REQUEST/i.test(text)) return hidden;
  const clean = text
    .replace(/\b[a-z][\w+.-]*:\/\/\S+|\?\S+/gi, (url) => needsPerson.test(url) ? hidden : '[地址]')
    .replace(/(?:\b[a-z]:[\\/]|\\\\|\/(?:private|var|tmp|users|home)\/)\S+/gi, '[路径]')
    .replace(/[\w.+-]{1,128}@[\w.-]+\.\w+/g, '[邮箱]');
  return clean.length <= 600 ? clean : clean.slice(0, 600 - truncated.length) + truncated;
}

// Keep device, check title, assertion and HTTP status in the identity; remove
// ephemeral runtime data. In particular, do not replace every number.
function stable(text: string) {
  return text
    .toLowerCase()
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/g, '<id>')
    .replace(/\b\d{4}-\d\d-\d\d[t ]/g, '')
    .replace(/\b(?:\d{1,2}:\d{2}:\d{2}(?:\.\d+)?(?:z|[+-]\d\d:\d\d)?|1\d{9}(?:\d{3})?)\b/g, '<time>')
    .replace(/\d+(?:\.\d+)?\s*(?:ms\b|s\b|毫秒|秒)/g, '<duration>')
    .replace(/(?:(?:localhost|127\.0\.0\.1|\[::1\]):|(?:\bport|端口)\s*[:=]?\s*)\d{1,5}\b/g, '<port>');
}

/** One guard per delivery. The metered adapter remains responsible for reserving
 * budget at dispatch. Here, stop on reported blockers before proposing a repair. */
export function createBrowserRepairGuard(maxRepairs: number) {
  const limit = Number.isSafeInteger(maxRepairs) ? Math.max(0, Math.min(2, maxRepairs)) : 0;
  const tried = new Set<string>();
  let attempts = 0;
  return (failed: readonly Check[], completedRounds: number): string | undefined => {
    const browser = failed.filter((check) => check.state === 'failed');
    if (!browser.length) return;
    if (!Number.isSafeInteger(completedRounds) || completedRounds < 0 || Math.max(completedRounds, attempts) >= limit)
      return '已达到网页自动修复轮次上限，请检查验收报告。';

    const keys = [];
    for (const { name, detail } of browser) {
      const text = safeBrowserDetail(name) + '\n' + safeBrowserDetail(detail ?? '');
      if (/预算|经费|限流|\bbudget(?:exceeded)?\b|\bstatus code[: ]+429\b/i.test(text) || isQuotaOrRateLimitError(text))
        return '预算或额度受限，请核对用量后再试。';
      if (needsPerson.test(text)) return '网页验收需要人工处理，已暂停自动修复。';
      keys.push(stable(text));
    }
    if (keys.some((key) => tried.has(key))) return '相同的网页验收问题再次出现，已停止自动修复。';
    for (const key of keys) tried.add(key);
    attempts++;
  };
}
