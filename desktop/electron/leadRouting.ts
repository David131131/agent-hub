import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_IDS, providerId, supportsRole, type AgentId } from '../../src/core/registry.js';
import { leadIntent, progressQuery, separateTester } from '../../src/core/leadIntent.js';
import { singleEdit } from '../../src/core/scheduling.js';
import type { Plan } from '../../src/core/types.js';
import type { LeadMode, LeadRoute } from '../src/shared/leadRouting.js';

// Route only self-contained requests. This function cannot grant a worker access,
// modify the team, resume a thread or issue an agent request.
const noEdit = /只读|仅(?:查看|检查|审阅)|只(?:看|检查|审阅)|不(?:必|用|需要|要|准|许|想)(?:让|用|使用|交给|派给|改|写|动|做|编|实现|编辑|开发|更新|修复)|禁止(?:使用|修改|写)|别(?:让|用|写|动|修改)|请勿|告诉我|如何|讲讲|\b(?:read[- ]only|do not|don['’]t|never|without (?:changing|modifying|editing)|tell me|show me|what|can (?:you|we|i))\b/i;
const discuss = /[?？]|先别|不要(?:修改|执行|动手|实现|写|开始|改动)|只(?:讨论|分析|建议|评估|解释|回答)|不(?:要)?动代码|能否|可否|可以吗|怎么|是否|有没有|你觉得|建议|讨论|仅分析|规划|计划|方案|解释|比较|分析一下|先看|先聊|别改|不改代码|\b(?:why|could|would|should|how|explain|discuss|evaluate|compare|advice|plan|planning|suggest|no changes|don't (?:edit|implement|start)|do not (?:edit|implement|start))\b/i;
const team = /多人|协作|并行|分工|分别|复核|评审|审查|前后端|前端.{0,240}后端|后端.{0,240}前端|分阶段|持续开发|逐步|依次|多阶段|转交|交接|部署|发布|迁移|重构|架构|安全审计|权限|账号|支付|数据库|删除|清空|全盘|全局|\b(?:team|collaborate|delegate|parallel|separately|review|handoff|independent|stages?|phases?|continuous|deploy|release|migrate|migration|delete|remove|architecture|refactor|security|auth|payments?|database)\b/i;
const previous = /上述|刚才|上次|之前|接着|继续|这个版本|按前面|按你|依照你|原会话|\b(?:continue|resume|previous|earlier|above|as discussed)\b/i;
const verb = /换成|调成|设为|设置为|修复|完善|更新|实现|增加|添加|修改|改成|改为|调整|重命名|新增|补充|更改|替换|编写|创建|\b(?:fix|implement|add|edit|replace|rename|change|update|create|write|set)\b/i;
const spec = /(?:按|依据|根据|遵循|实现|照|参照|完成).{0,65}readme(?:\.md)?|readme(?:\.md)?.{0,40}(?:要求|规范|需求|规则)|\b(?:per|from|according to|in|follow|implement)\b.{0,45}\breadme\b/i;
const source = /(?<![\w./-])(?:[\w-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|vue|html|css|scss|swift|kt|md|sql)(?![\w-])/gi;

export interface RouteInput {
  text:string;
  mode:LeadMode;
  workers:AgentId[];
  enabled:AgentId[];
  preferred:AgentId;
  first:boolean;
  hasReadme:boolean;
}
export function decideRoute(input:RouteInput):LeadRoute {
  const {text:request,mode,workers,enabled,preferred,first,hasReadme}=input;
  const text=request.trim().replace(/\s+/g,' ');
  const deep:LeadRoute={level:'deep',reason:'complex',request};
  if(mode==='deep'||!text||text.length>4000||request.length>8000||request.includes('\0')||
     leadIntent(text)!=='normal'||progressQuery(text)||noEdit.test(text)||discuss.test(text)||team.test(text)||separateTester(text)||previous.test(text)||
     !verb.test(text)||!first) return deep;
  // Resolve exact native identities only. Never redirect a named unavailable
  // agent or guess which of several accounts a vendor name refers to.
  const tags=text.match(/@[\p{L}\p{N}_-]+/gu)??[];
  if(tags.length>1||text.includes('@')&&!tags.length)return deep;
  const named=tags.length?enabled.filter(id=>id.includes('@')&&id.endsWith(tags[0]!)):[];
  if(tags.length&&named.length!==1)return deep;
  const normalized=text.replace(/LM\s+Studio/gi,'lmstudio').replace(/豆包/g,'doubao')
    .replace(/智谱/g,'glm').replace(/千问/g,'qwen').replace(/自定义\s*API/gi,'compatible')
    .replace(/Antigravity/gi,'gemini').replace(/DeepSeek/gi,'dsh');
  const mentions=AGENT_IDS.filter(id=>new RegExp('(?<![a-z0-9_])'+id+'(?![a-z0-9_])','i').test(normalized));
  const matches=named.length?named:enabled.filter(id=>mentions.includes(providerId(id)));
  if(mentions.length>1 || (mentions.length && named.some(id=>!mentions.includes(providerId(id)))) ||
     (mentions.length || named.length) && (matches.length!==1 || !workers.includes(matches[0])) ||
     !matches.length&&/(?:请让|交给|派给|叫|安排|指派|指定|请用|使用|让\s*[A-Za-z])|\b(?:assign to|delegate to|have \w+ (?:edit|change|fix))\b/i.test(text))return deep;
  const member=matches[0]??(workers.includes(preferred)?preferred:workers[0]);
  if(!member||!supportsRole(member,'worker'))return deep;
  const doc=spec.test(text)&&hasReadme;
  const paths=new Set((text.match(source)??[]).map(s=>s.trim().replace(/^[^\w.-]/,'' )).filter(s=>!/^readme\.md$/i.test(s)));
  // A small style or copy request can include an explicit test without
  // requiring paid planning. Never infer permission or pick an extra reviewer.
  const styleEdit = text.length<=145 && paths.size<=1 &&
    /文案|措辞|行距|圆角|边距|字号|字体|字色|颜色|色值|间距|阴影|对齐|\b(?:color|colour|padding|margin|radius|spacing|typo|wording|alignment)\b/i.test(text) &&
    !/多处|所有|同时|全站|逻辑|后端|接口|功能|性能|状态管理|\b(?:across|all|server|api|performance|workflow)\b/i.test(text);
  const specific=singleEdit(text) || styleEdit || (paths.size===1&&text.length<=600) ||
    (!!matches.length&&text.length<=350) ||
    (mode==='economy'&&text.length<=150&&/按钮|文本|标题|字号|颜色|文案|样式|typo|button|label|heading/i.test(text));
  if (mode==='manual'||doc||specific)
    return {level:'local',reason:mode==='manual'?'manual':matches.length?'specified':doc?'document':'edit',member,request};
  return {level:'light',reason:'uncertain',request};
}

// Bounded, path-free planning hints. Stat a fixed allowlist only. No project
// commands, free-form path arguments, dependency manifests or file bodies.
const hints = ['README.md','package.json','tsconfig.json','pyproject.toml','Cargo.toml','go.mod','src','app','test','tests','web','server'];
const entries=new Map<string,{signature:string;summary:string;hasReadme:boolean}>();
export function projectHints(dir:string,key:string){
  const stamps:string[]=[], present:string[]=[];
  for(const name of hints){
    let s;
    try { s=lstatSync(join(dir,name),{throwIfNoEntry:false}); }
    catch { continue; }
    if(!s||!(name.includes('.')?s.isFile():s.isDirectory()))continue;
    stamps.push([name,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':'));
    present.push(name);
  }
  const signature=stamps.join('|');
  const cached=entries.get(key);
  if(cached?.signature===signature)return cached;
  const entry={signature,summary:present.join(', '),hasReadme:present.includes('README.md')};
  if(entries.size>=48) entries.delete(entries.keys().next().value!);
  entries.set(key,entry);
  return entry;
}

// Display only verbatim, affirmative validation sentences. The full request
// is always retained, including exclusions. This is never a command parser.
export function statedAcceptance(request:string) {
  const affirmative=/验收|(?:补(?:充|齐)?|新增|添加|增加|运行|执行|编写|通过)[^。！？；\n]{0,28}(?:回归|测试|用例)|(?:运行|执行|通过)\s*(?:npm|pnpm|yarn|node|pytest|cargo|go|bun|deno)\b|\b(?:run|add|write|pass|include)\b[^.!?\n]{0,36}\b(?:tests?|coverage|checks?|pytest|regressions?)\b/i;
  const excluded=/不要|不得|不应|不能|无需|暂不|不准|不必|不许|禁止|不运行|跳过|请勿|先别|别运行|不需要|\b(?:no|not|never|don't|skip|avoid|without)\b/i;
  // Keep a preceding “do not” attached to its object. If a sentence
  // mixes an unrelated restriction and an explicit test, keep it verbatim.
  const lines=request.match(/[^。！？；\n]+(?:[。！？；\n]|$)/gu)??[];
  return [...new Set(lines.map(s=>s.trim()).filter(s=>s.length<=360 && affirmative.test(s) && (!excluded.test(s) ||
    /(?:不得|禁止|不要|不能|不)(?:联网|安装|访问[^，。]*|操作 Git|修改(?:原有|已有)?测试)[，,]/.test(s) &&
    !excluded.test(s.replace(/(?:不得|禁止|不要|不能|不)(?:联网|安装|访问[^，。]*|操作 Git|修改(?:原有|已有)?测试)[，,]/g,'')))))].join('\n');
}

export function localPlan(route:LeadRoute):Plan {
  if(route.level!=='local'||!route.member)throw Error('缺少本地分工。');
  const title=route.request.trim().replace(/\s+/g,' ').split(/[。！？\n]/)[0].slice(0,96)||'Project task';
  return {goal:title,summary:'',tasks:[{id:'work',title,type:'general',agent:route.member,
    instructions:route.request,dependsOn:[], acceptance:statedAcceptance(route.request)}]};
}
