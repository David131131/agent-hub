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

// Describe only relevant probes, never turn capability names into a to-do
// list. Actual execution and consent do not depend on these keyword matches.
function spotChecks(request: string): string {
  const labels: string[] = [];
  if (/音量|静音|\b(?:volume|mute)\b/iu.test(request)) labels.push('音量');
  if (/搜索|\bsearch\b/iu.test(request)) labels.push('搜索');
  const favorites = /收藏|\bfavou?rites?\b/iu.test(request);
  if (favorites) labels.push(/筛选|只看|\b(?:only|filters?)\b/iu.test(request) ? '收藏和筛选' : '收藏');
  if (/主题|\btheme\b/iu.test(request)) labels.push('主题');
  if (/标签页|\btabs?\b/iu.test(request)) labels.push('标签页');
  if (labels.includes('音量') && /上下键|上下方向键|键盘调音量|\barrow (?:up|down)\b/iu.test(request)) labels.push('方向键调音量');
  return labels.length ? '可识别时抽查' + labels.join('、') + '。' : '抽查可识别的控件。';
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
    // A frontend can be an IPC client. "Page" alone doesn't imply a static site.
    const site = page || /静态页|静态网站|网页|网站|浏览器|播放器|\b(?:html?|website|browser|static site)\b/iu.test(request);
    hints.push('Hub 验文件，按授权跑项目检查。');
    if (page) {
      hints.push('根目录 index.html 无 package.json 时离线查资源、经典 JS、7 种尺寸、双主题和控制台，抽查播放切换。');
      if (extended) hints.push(spotChecks(request));
    } else if (site) hints.push('无 package.json 的静态页另查资源与经典脚本。');
    // A coverage list alone can prompt another item-by-item walkthrough.
    // Ask for one result set, never fewer required tests or reproductions.
    if (!repeatExpected && scope !== 'investigation') {
      hints.push(site
        ? '集中验证关键缺口，避免逐步截图或轮询。'
        : '集中验证关键缺口，长任务等汇总。');
      hints.push('必测项完成且证据充分即交付。');
    } else hints.push('补验核心行为。');
  }
  if (guidance && !disabled!.includes('validation-scope')) {
    if (repeatExpected) hints.push('可按需多次复现，记录触发条件和差异。');
    else if (scope === 'investigation') hints.push('交叉核对边界、失败恢复及关联功能。');
    else if (scope === 'focused') hints.push('先核对改动与相邻状态，有风险再扩大范围。');
  }
  if (guidance && web && /播放器|音乐|电台|插画|视觉|美术|听感|\b(?:audio|radio|music|artwork)\b/iu.test(request))
    hints.push('听感与美感留给评审。');
  return {
    summary,
    advice: {mode, checks:settings.enabled, page, coverage:hints.join('')},
    observe: guidance && !disabled!.includes('progress-detection') && !repeatExpected,
  };
}
