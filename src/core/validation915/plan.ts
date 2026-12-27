import { skillSettings, type LeadSkill } from '../leadSkills/index.js';
import type { ValidationMode, ValidationSummary } from '../validationPolicy.js';
import { validationScope } from './scope.js';

type Settings = { enabled: boolean; mode?: ValidationMode; browserChecks?: boolean };
interface Authorized {
  page?: boolean; // existing, trusted batch checker with user consent
  extended?: boolean; // additional offline actions covered by the same dialog
}

export function offerInteractions(settings: Settings, goal: string, tasks: readonly {prompt:string}[]) {
  if (!settings.enabled || settings.browserChecks === false) return false;
  const mode = settings.mode ?? 'smart';
  return [goal, ...tasks.map(t=>t.prompt)].some(text=>validationScope(text, mode).offerExtended);
}

function preferences(): readonly LeadSkill[] | undefined {
  try { return skillSettings().disabled; } catch { return undefined; }
}

/** Derive a short division of work without another model turn. An intention
 * is never a successful receipt. Never infer access from the user's prompt. */
export function validationPlan(
  request: string,
  settings: Settings,
  authorized: Authorized = {},
  disabled = preferences(),
) {
  const mode = settings.mode ?? 'smart';
  const { scope, repeatExpected, page: web } = validationScope(request, mode);
  const page = !!authorized.page && settings.enabled && settings.browserChecks !== false;
  const extended = page && !!authorized.extended && (mode === 'smart' || mode === 'deep');
  const summary: ValidationSummary = {mode, scope, checks:0, ...(extended ? {extended} : {})};
  const guidance = settings.enabled && mode !== 'native' && !!disabled && !disabled.includes('efficient-validation');
  const hints: string[] = [];
  if (guidance && !disabled!.includes('verification-ownership')) {
    hints.push('Hub 另验文件，按授权运行项目检查。');
    if (web || page) {
      hints.push('无 package.json 的静态页另查本地资源和经典脚本语法。');
      if (page) {
        hints.push('根目录 index.html 离线批查 7 种尺寸、双主题、控制台，抽查播放和切换。');
        if (extended) hints.push('可识别时抽查音量、搜索、筛选、标签页、收藏、主题和键盘。');
      }
    }
    hints.push('专测未覆盖的核心行为，缺证据标待验。');
  }
  if (guidance && !disabled!.includes('validation-scope')) {
    if (repeatExpected) hints.push('可按需多次复现，记录触发条件和差异。');
    else if (scope === 'investigation') hints.push('交叉核对边界、失败恢复及关联功能。');
    else if (scope === 'focused') hints.push('先核对改动与相邻状态，有风险再扩大范围。');
  }
  if (guidance && web && /播放器|音乐|电台|插画|视觉|美术|听感|\b(?:audio|radio|music|artwork)\b/iu.test(request))
    hints.push('听感和美感留给人工或指定评审。');
  return {
    summary,
    advice: {mode, checks:settings.enabled, page, coverage:hints.join('')},
    observe: guidance && !disabled!.includes('progress-detection') && !repeatExpected,
  };
}
