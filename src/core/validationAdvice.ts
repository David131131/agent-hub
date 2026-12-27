import { canHostHub, providerId, type AgentId } from './registry.js';
import { skillSettings } from './leadSkills/index.js';

export interface ValidationContext {
  checks: boolean;
  page?: boolean;
  image?: boolean;
  repair?: boolean;
}

/**
 * Verifier responsibilities, not a tool policy. Do not touch the provider
 * executable, transport, model, reasoning effort, MCP or session settings.
 */
export function validationAdvice(agent:AgentId, request:string, context:ValidationContext):string {
  const provider=providerId(agent);
  const browser=/网站|网页|页面|单页|播放器|浏览器|前端|响应式|移动端|手机端|多尺寸|布局|\b(?:css|html|web(?:site|page)?|player|browser|viewport|layout|responsive|mobile)\b/i.test(request);
  if (provider==='kimi' || !(context.image || context.repair || browser ||
      /测试|验收|复核|调试|自测|验证|回归|\b(?:debug|check|verify|test|validate|regression)\b/i.test(request))) return '';
  const lines:string[]=[];
  if (context.image) lines.push(provider==='dsh'
    ? '本轮新图是仅供复制的资源文件。用文件工具按原字节接入，不要尝试解读或再次生成。'
    : '图片 1 是本次开发用图，其他附件仅供参考。按任务使用新图，勿再次生图。');
  let disabled;
  try {disabled=skillSettings().disabled;} catch {return lines.join('');}
  if (context.repair && !disabled.includes('targeted-repair'))
    lines.push('聚焦失败证据及受影响文件，保留原验收标准。');
  if (context.checks && !disabled.includes('efficient-validation')) {
    const page=browser && context.page;
    lines.push(page
      ? '交付后 Hub 本地批查独立静态首页的资源、经典 JS、7 种尺寸、控制台及可识别的播放控件。'
      : 'Hub 将按项目设置统一验收候选。');
    // No additional model turn. Match the actual native way of handling
    // tools, without suggesting unsupported commands to restricted clients.
    const hint = provider==='codex' ? '合并工具检查，只取失败片段，避免循环读图、整页快照和长输出。' :
      provider==='claude' ? '合并关联读取，用一次批查汇总异常，避免分派重复探索或回传完整日志。' :
      provider==='gemini' ? '合并文件与界面核验，只看异常截图，避免重读大附件或重复生成。' :
      provider==='dsh' ? '按相关文件和行定位，批量验证，只取异常摘要，避免反复列目录。' :
      canHostHub(agent) ? '先定向查找再读取所需行，仅在必要时请求运行检查。' : '';
    lines.push(hint, canHostHub(agent) ? '在已授权工具范围内核对关键行为。' : '按需使用原生工具补查关键行为。',
      '保留用户指定的测试。报告实际结果，勿将待验项写成通过。');
  }
  return lines.join('');
}
