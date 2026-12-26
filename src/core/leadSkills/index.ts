import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicJson, hubHome } from '../configFiles.js';
import { containsSecret } from '../assistance.js';
import { leadIntent, separateTester } from '../leadIntent.js';
import { builtins } from './builtins.js';

export const skillIds = ['strategy','team','tokens','continuous','quality','recovery','memory','communication'] as const;
export type LeadSkill = typeof skillIds[number];
export const preferencesSchema = z.object({
  disabled: z.array(z.enum(skillIds)).max(8).refine(v=>new Set(v).size===v.length),
  preference: z.string().trim().max(500).refine(s=>!containsSecret(s) && !/[\u0000-\u0008\u000b-\u001f]/.test(s)),
}).strict();
export type SkillPreferences = z.infer<typeof preferencesSchema>;
const file = ()=>join(hubHome(),'lead-skills.json');
export function skillSettings(): SkillPreferences {
  try { return preferencesSchema.parse(JSON.parse(readFileSync(file(),'utf8'))); }
  catch(e) {
    if ((e as NodeJS.ErrnoException).code==='ENOENT') return {disabled:[],preference:''};
    throw Error('Invalid Lead Skills settings');
  }
}
export function saveSkills(settings:SkillPreferences){
  const value=preferencesSchema.parse(settings);
  atomicJson(file(),value);
  return value;
}

// Per-turn context. Never install project skills into a vendor's home or expose
// a script/command loader. A single planning turn can include a team meeting.
export const demand = new AsyncLocalStorage<{id:string; skills:LeadSkill[]; lightIndex?:string}>();

export function selectSkills(text:string,prefs:SkillPreferences) {
  const intent=leadIntent(text);
  const pick=new Set<LeadSkill>();
  // A feature that handles a network failure is not a stalled development run.
  const problem = text.replace(/(?:处理|展示|模拟|显示|覆盖|捕获|提示|支持)(?:[\p{L}、， ]{0,28})?(?:网络失败|请求失败|失败状态|冲突提示|冲突和网络失败)|\b(?:handle|display|show|simulate) (?:network |request )?(?:errors?|failures?)\b/giu,'');
  const recovery=/失败|卡住|重试|登录|报错|冲突|权限|blocked|failure|retry|failed|error|conflict|permission|login/i.test(problem);
  const review=/验收|评审|测试|检查|复核|审阅|review|verify|test|validate|check/i.test(text);
  const multi=separateTester(text) || /团队|分工|并行|多人|协作|分别|并发|独立(?:处理|实现|开发|完成|复核|评审|审查)|前后端|前端[\s\S]{0,300}后端|后端[\s\S]{0,300}前端|不需等待对方|team|parallel|collaborat|independent(?:ly)?\b|front[ -]?end[\s\S]{0,300}back[ -]?end/i.test(text) ||
    new Set(text.toLowerCase().match(/claude|gemini|codex|\bdsh\b/g)??[]).size>1;
  const stages=/阶段|持续|分步|接着|继续开发|milestone|stage|phase|continu(e|ous)|step by step/i.test(text);
  const dev=intent==='plan'||(intent==='normal' && (multi || stages || /帮我|做|实现|修复|改|构建|开发|重构|新增|完善|优化|写|build|create|add |develop|implement|refactor|fix |update|change|edit |improve/i.test(text)));
  if(dev) pick.add('strategy');
  if(multi && intent!=='discuss') pick.add('team');
  if(dev && (multi||stages||text.length>160) || /token|额度|用量|预算|budget/i.test(text)) pick.add('tokens');
  if(stages && intent!=='discuss') pick.add('continuous');
  if(review) pick.add('quality');
  if(recovery) pick.add('recovery');
  if(/记忆|上次|之前|历史|约定|沿用|memory|previous|earlier|last time/i.test(text)) pick.add('memory');
  if(!dev || !pick.size) pick.add('communication');
  return [...pick].filter(id=>!prefs.disabled.includes(id));
}
export function leadGuidance(text:string) {
  let prefs:SkillPreferences;
  try { prefs=skillSettings(); } catch { return ''; }
  const turn=demand.getStore();
  const ids=selectSkills(text,prefs).filter(id=>turn?.lightIndex===undefined ||
    (id!=='continuous' && id!=='team'));
  if(turn)for(const id of ids) if(!turn.skills.includes(id)) turn.skills.push(id);
  const lines=ids.map(id=>builtins[id] as string);
  if(prefs.preference)lines.push('个人偏好（仅供参考，不代表授权，不得替代本轮要求）'+JSON.stringify(prefs.preference));
  return lines.length ? [builtins.lead,...lines].join('\n') : '';
}
