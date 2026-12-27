import { leadIntent } from './leadIntent.js';
import { providerId, type AgentId } from './registry.js';

// Only consider the current user instruction. Never infer permission from
// attachments, filenames, chat history, code snippets or an agent's output.
function instruction(input: string) {
  return input.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|^\s*>.*$|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|(?:^|\s)'[^'\n]*'(?=\s|[.,;!?]|$)/gm, ' ').trim();
}

const visual = /配图|插画|图片|图像|照片|标志设计|徽标|生图|作图|出图|画图|海报|封面|参考图|效果图|设计稿|主视觉|视觉稿|背景图|素材图|横幅|插图|原画|壁纸|头像|图标|概念图|宣传图|配一幅|画一(?:个|幅|张|只)|(?:这|把|张|幅|个|上|的)图(?!表|例|形化)|\b(?:image|photo|illustration|artwork|poster|wallpaper|banner|logo|icon|mockup|hero art|cover art|picture|portrait|thumbnail)s?\b/iu;
const creation = /生成|画一|制作|创作|绘制|重绘|生图|配图|出图|作图|图给画|渲染|\b(?:generate|draw|paint|illustrate|render|produce|redraw|reimagine)\b/iu;
const development = /(?:生图|图片生成|图像生成|海报生成)(?:器|功能|接口|能力|工具|按钮|模型|服务|流程|系统)|(?:图片|图像|海报)(?:库|上传|压缩|加载|懒加载|管理|存储|预览|下载|编辑器)|\bimage (?:generat(?:or|ion (?:api|tool|service|feature))|upload|editor|gallery|compression|loader)\b/iu;

const programming = /(?:编写|开发|实现|添加|生成|写)(?:一个|一套|相关|一些|这段|一段)?(?:代码|脚本|函数|组件|插件|接口)|生成.{0,16}(?:代码|示例|文案|提示词|教程)|\b(?:write|build|create|generate|implement|develop) (?:a |an |the )?(?:code|components?|scripts?|functions?|prompts?|apis?|tutorials?)\b/iu;
function clauses(text: string) {
  return text.split(/[，。；\n,;]|然后|接着|再让|\band then\b/iu).map(c => c.trim()).filter(Boolean);
}

export function imageIntent(input: string) {
  const text = instruction(input);
  if (!text || leadIntent(input) !== 'normal' || /^[{[]/.test(text)) return;
  if (/(?:不要|不必|不需要|无需|禁止|暂不|不用|别|先不|不想|不准|不允许|不做).{0,20}(?:生成|创作|画|配图|做图|生图|出图|图片|插画|封面|海报)|(?:只要|只需|只写|仅需|只给|只做).{0,12}(?:文案|构思|思路|提示词|建议|描述|代码|分析)|(?:如何|怎么|能不能|是否|可不可以|可以.{0,26}吗|支持.{0,18}吗)|(?:想法|讨论|解释|分析).{0,6}(?:这[份张个]|一下)|\b(?:do not|don't|don’t|never|avoid|without (?:drawing|generating)|no need|how (?:do|can|would|to)|can (?:you|i|we)|is it possible|(?:discuss|explain|analy[sz]e|describe) only|(?:prompt|text|code) only)\b/iu.test(text))
    return;
  if (/^(?:什么|为什么|请问|能否)|[?？]\s*$/iu.test(text)) return;
  if (/(?:只|仅)(?:生成|提供|返回|输出|编写|修改)?(?:图片|海报|插画|图像)?(?:的|用的)?(?:说明|描述|创意|文案|提示词|代码)|(?:不|别|禁止|无需)(?:再|用|必|要|进行|调用|直接|帮我)*\s*(?:生图|作图|出图|画图|生成图片|生成图像)|\b(?:no (?:new )?(?:images?|graphics?|artwork|pictures?)|without (?:an? |any )?(?:images?|graphics?|artwork|pictures?)|just (?:a |the )?(?:prompt|description|idea)|prompt for (?:an? )?(?:image|picture|illustration|poster))\b/iu.test(text)) return;
  const subject = text.replace(/(?:调用|使用|用)(?:一下)?(?:原生)?(?:生图|图片生成)(?:工具|模型)/g, '生图');
  if (development.test(subject) || programming.test(subject)) {
    // A separate development task mustn't hide a real request for artwork.
    // Conversely, "read the image, generate code" is not an art request.
    if (!clauses(subject).some(part => visual.test(part) && creation.test(part) && !development.test(part) && !programming.test(part))) return;
  }
  if (!visual.test(subject)) {
    // A design request may benefit from an image. The proposal still needs
    // separate approval unless the user explicitly asked for an actual image.
    if (/(?:设计|制作|搭建|做一?个|做一?套).{0,18}(?:官网|落地页|首页|宣传页|作品集页面|宣传网站)|\b(?:design|build|create) (?:a |an |the )?(?:[\w-]+ ){0,4}(?:landing page|home ?page|portfolio site)\b/i.test(text)) return 'suggest' as const;
    return;
  }
  if (creation.test(subject)) return 'explicit' as const;
  if (/需要|想要|补充|搭配|缺少|缺一|设计|做|换成|改成|变成|给我|来一张|\b(?:need|want|missing|include|make|create|design|give me|add)\b/iu.test(subject)) return 'suggest' as const;
}

/** Only a clear instruction to produce an actual image qualifies for
 * unattended generation. Ambiguous design requests always ask first. */
export function explicitArtwork(input: string) {
  const text = instruction(input);
  return imageIntent(input) === 'explicit' && clauses(text).some(part =>
    !development.test(part) && !programming.test(part) && /(?:生图|出图|画一(?:张|幅|个|只)|(?:生成|绘制|制作|画|创作|重绘)(?:一张|一幅|一个|一只|张|幅|个)?[^。；！？\n]{0,16}(?:图(?!表|书|形化)|插画|照片|封面|海报|主视觉|头像|壁纸|横幅|徽标)|把图给?生成|\b(?:generate|draw|paint|render|illustrate|redraw)\s+(?:[\w-]+\s+){0,5}(?:image|picture|illustration|poster|photo|artwork|banner|logo|icon|portrait|mockup|wallpaper)\b)/iu.test(part));
}

/** Narrow to an explicitly requested artist, including named members. */
export function imageCandidates(input: string, available: readonly AgentId[]): AgentId[] {
  const requested = new Set<string>();
  const parts = clauses(instruction(input));
  for (const [index, clause] of parts.entries()) {
    if (development.test(clause) || programming.test(clause)) continue;
    const names = clause.matchAll(/(?:^|让|用|交给|请|由|给|@|\s)\s*@?(codex|gemini|claude|dsh|kimi)\b(?:@([\p{L}\p{N}_-]{1,20}))?/giu);
    for (const match of names) {
      const tail = clause.slice(match.index! + match[0].length, match.index! + match[0].length + 38);
      const suffix = match[2]?.replace(/(?:负责|来|去)?(?:生图|生成|出图|画|绘制|制作|设计|配图|作图).*$/, '');
      // "Ask Gemini to use my sketch, draw a poster, then let Codex
      // build the site." Only carry the subject over a short reference
      // clause, and never over another explicit recipient.
      const next = parts[index + 1] ?? '';
      const followingArt = /参考|参照|根据|按照|照着|借鉴|\b(?:reference|sketch|photo|drawing|based on|use|using)\b/iu.test(tail) &&
        !/\b(?:codex|gemini|claude|dsh|kimi)\b/iu.test(next) && creation.test(next) &&
        !programming.test(next) && !development.test(next);
      if (followingArt || creation.test(tail) || /画|设计|做.{0,10}(?:图|海报|封面)|\b(?:create|design)\b/i.test(tail) ||
          (match[2] && suffix !== match[2]) || (visual.test(clause) && /(?:交给|使用|用|with|by)\s*@?(?:codex|gemini|claude|dsh|kimi)/i.test(clause))) {
        requested.add(match[1].toLowerCase() + (suffix ? '@' + suffix : ''));
      }
    }
  }
  return [...new Set(available)].filter(id => {
    const provider = providerId(id);
    return (provider === 'codex' || provider === 'gemini') &&
      (!requested.size || requested.has(id) || requested.has(provider));
  });
}
