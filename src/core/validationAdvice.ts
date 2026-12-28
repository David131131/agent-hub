import { canHostHub, providerId, supportsRole, type AgentId } from './registry.js';
import { skillSettings } from './leadSkills/index.js';
import type { ValidationMode } from './validationPolicy.js';

export interface ValidationContext {
  mode?: ValidationMode;
  /** Host-owned, project-specific responsibilities. Never infer these from a prompt. */
  coverage?: string;
  checks: boolean;
  page?: boolean;
  image?: boolean;
  repair?: boolean;
  investigation?: boolean;
  focused?: boolean;
}

function workerHint(agent: AgentId, context: ValidationContext) {
  if (canHostHub(agent)) return '合并已授权的独立读取，检查须批准。';
  switch (providerId(agent)) {
    case 'codex':
      if (context.page && !context.investigation && !context.focused)
        return '尽量用一次脚本串联交互断言，只取汇总与失败行，按缺陷调试。';
      return '批跑关联项，只取汇总与失败行。';
    case 'claude':
      return '按相关路径合查，子任务共享定位与失败行。';
    case 'gemini':
      return '批查后汇总异常，只重读有变化的素材。';
    case 'dsh':
      return '按路径和行定位，批查异常，少列目录。';
    default:
      return '';
  }
}

/** Reviewers receive evidence, never a worker tool grant. */
export function reviewAdvice(agent: AgentId, mode: ValidationMode): string {
  if (!mode || mode === 'native') return '';
  try {
    if (skillSettings().disabled.includes('efficient-validation')) return '';
  } catch {
    return '';
  }
  const focus =
    mode === 'deep'
      ? '逐项对照验收标准、失败复现和回归证据。'
      : mode === 'economy'
        ? '只列影响交付的问题和证据缺口。'
        : '优先核对变更、失败和证据冲突。';
  return (
    focus +
    (supportsRole(agent, 'worker')
      ? '仅在有疑点时按权限只读核对，缺证据标未验。'
      : '只依据所给材料做文字复核，缺证据标未验，不声称读过文件或执行过测试。')
  );
}

/**
 * Verifier responsibilities, not a tool policy. Do not touch the provider
 * executable, transport, model, reasoning effort, MCP or session settings.
 */
export function validationAdvice(agent: AgentId, request: string, context: ValidationContext): string {
  const provider = providerId(agent);
  const browser =
    /网站|网页|页面|单页|播放器|浏览器|前端|响应式|移动端|手机端|多尺寸|布局|\b(?:css|html|web(?:site|page)?|player|browser|viewport|layout|responsive|mobile)\b/i.test(
      request,
    );
  if (
    provider === 'kimi' ||
    (context.mode && !canHostHub(agent) && !supportsRole(agent, 'worker')) ||
    !(
      (context.mode && context.coverage) ||
      context.image ||
      context.repair ||
      browser ||
      /测试|验收|复核|调试|自测|验证|回归|\b(?:debug|check|verify|test|validate|regression)\b/i.test(request)
    )
  )
    return '';
  const lines: string[] = [];
  if (context.image)
    lines.push(
      provider === 'dsh'
        ? '本轮新图是仅供复制的资源文件。用文件工具按原字节接入，不要尝试解读或再次生成。'
        : '图片 1 是新图，勿再次生图。其余附件按用户指定用途，默认参考。',
    );
  if (context.mode === 'native') return lines.join('');
  let disabled;
  try {
    disabled = skillSettings().disabled;
  } catch {
    return lines.join('');
  }
  if (context.mode) {
    if (!context.checks) return lines.join('');
    if (context.repair && !disabled.includes('targeted-repair'))
      lines.push('先按原条件复现，改后回归原失败项。');
    if (!disabled.includes('efficient-validation')) {
      if (context.coverage) lines.push(context.coverage);
      lines.push(
        context.mode === 'deep' ? '查边界和关联回归。'
          : context.mode === 'economy' ? '优先查直接影响。'
          : context.investigation ? '' : '同版同环境合查，改后复验。',
        workerHint(agent,context),
        '保留用户指定的测试、项目必测项与故障复现。未验标明。',
      );
    }
    return lines.join('');
  }
  // Older callers supply no policy or responsibility statement.
  if (context.repair && !disabled.includes('targeted-repair')) lines.push('聚焦失败证据及受影响文件，保留原验收标准。');
  if (context.checks && !disabled.includes('efficient-validation')) {
    const page = browser && context.page;
    lines.push(
      page
        ? '若根目录有 index.html 且无 package.json，Hub 批查资源、经典 JS、7 种尺寸、控制台，抽查播放和切台。'
        : 'Hub 将按项目设置统一验收候选。',
    );
    // No additional model turn. Match the actual native way of handling
    // tools, without suggesting unsupported commands to restricted clients.
    const hint =
      provider === 'codex'
        ? '合并工具检查，只取失败片段，避免循环读图、整页快照和长输出。'
        : provider === 'claude'
          ? '合并关联读取，用一次批查汇总异常，避免分派重复探索或回传完整日志。'
          : provider === 'gemini'
            ? '合并文件与界面核验，只看异常截图，避免重读大附件或重复生成。'
            : provider === 'dsh'
              ? '按相关文件和行定位，批量验证，只取异常摘要，避免反复列目录。'
              : canHostHub(agent)
                ? '先定向查找再读取所需行，仅在必要时请求运行检查。'
                : '';
    if (page)
      lines.push('无须重复 Hub 覆盖项。其余关键行为尽量一次批查，无缺陷就交付，受限就标未验，勿逐步截图或轮询。');
    lines.push(
      hint,
      canHostHub(agent) ? '仅用已授权工具。' : '按需用原生工具。',
      '保留用户指定的测试和项目必测项。报告实测，待验不算通过。',
    );
  }
  return lines.join('');
}
