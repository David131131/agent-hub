import { separateTester } from '../../src/core/leadIntent.js';
import { schedule, writeTargets } from '../../src/core/scheduling.js';
import type { Plan } from '../src/shared/types.js';
import type { JoinCheck } from '../src/shared/coordination.js';

export const stagesRequested = (s: string) =>
  /分阶段|持续开发|按阶段|逐步(?:确认|授权|验收)|每阶段|分步(?:实施|开发|验收)|multi.?stage|continu(?:ous|e) development|each (?:stage|phase)|stage by stage/i.test(s) ||
  /(?:依次|按顺序|串行)(?:执行|完成|开发|处理|交付)|(?:不要|不得|禁止|别)并行|\b(?:sequentially|one at a time|in sequence|(?:do not|don't|never) (?:run |execute |work )?(?:these |the |both )?(?:tasks? )?in parallel)\b/i.test(s);
const separate = /独立(?:复核|检查|评审|审查|验收|验证)|单独(?:测试|验证|验收|派发)|不同成员|第三(?:人|位)|另[请派]|不同的?人|[三3]个?(?:任务|成员|人)|independent(?:ly)? (?:code )?(?:review|verify|validation|test)|separate (?:review|test|task|agent)|third (?:agent|member)|second opinion/i;
const explicitReadOnly = /(?:不|不得|禁止|不要|无需|不允许)(?:新增或)?(?:修改|改动|写入|编辑|更改)(?:任何|项目|已有|现有|任何项目)?(?:文件|代码)|只读(?:检查|验收|验证|测试|联调)|\bread[- ]only\b|\b(?:do not|don't|without) (?:change|changing|modify|modifying|edit|editing|write|writing)(?: any)? (?:files?|code)\b/gi;
const writes = /增(?:加|补|删)|新增|添加|创建|新建|改动|修改|更改|编辑|编写|写入|落盘|生成(?:报告|文件)|更新(?![、。；，\s]*[、。；，])|发布|部署|修复(?:问题|代码|错误|失败)|补充(?:测试|用例)|(?:写|改|修复|实现|生成|保存|接入|重写)(?:入)?\s*(?:[\w./-]+\.[a-z]|文件|脚本|报告|代码|文档|新的|功能|接口|测试)|补测|安装|删除|重构|改造|变更文件|\b(?:add|write|create|fix|patch|commit|deploy|generate|edit|install|update|delete|modify|implement|refactor|publish)\b/i;

// Only an unassigned, explicitly read-only final check depending on BOTH
// independent writers may be shown as a checklist. Keep the full original
// plan for every non-parallel choice, including manual and continuous work.
export function joinCheckFor(plan: Plan, request: string, assigned = false): JoinCheck | undefined {
  if (assigned || plan.tasks.length !== 3 || stagesRequested(request) || separateTester(request) || separate.test(request)) return;
  const [a,b,c]=plan.tasks;
  if (c.agent || c.type!=='testing' || a.dependsOn.length || b.dependsOn.length ||
      c.dependsOn.length!==2 || ![a.id,b.id].every(id=>c.dependsOn.includes(id)) ||
      !c.instructions.trim() || c.instructions.length>16000 || c.title.length>256 ||
      (c.acceptance?.length??0)>16000 || !writeTargets(a).size || !writeTargets(b).size ||
      schedule({...plan,tasks:[a,b]}).waves.length!==1) return;
  const text=c.title+'\n'+c.instructions;
  const acceptance=c.acceptance??'';
  if (separateTester(text) || separateTester(acceptance) || separate.test(acceptance) ||
      writes.test(acceptance.replace(explicitReadOnly,' ').replace(/新增(?:的)?测试(?:均|全部)?通过/g,''))) return;
  const rest=text.replace(explicitReadOnly,' ');
  // "核对两端新增测试" describes existing tests. If any other action
  // remains ambiguous keep the original task, with its separate approval.
  const actions=rest.replace(/(?:核对|检查|运行|报告|记录|验证|统计)(?:原(?:有)?测试[、与和及]|两端|双方|各自|原有|已){0,3}新增(?:的|的独立)?测试/g,'')
    .replace(/(?:不创建文件|不新增文件|无需更新文档|不安装依赖|无越界文件变更|说明最小修复范围|提供修复建议)/g,'');
  if (text===rest || separate.test(text) || writes.test(actions) ||
      !/验证|检查|联调|验收|测试|核对|\b(?:check|verify|test|validate)\b/i.test(text)) return;
  return {taskId:c.id,title:c.title,instructions:c.instructions,acceptance:c.acceptance};
}

// Choosing one worker for implementation + dependent tests/docs does not
// discard a task. mergedAssignment preserves every original requirement.
export function hasSupportingTasks(plan: Plan, request: string) {
  if (plan.tasks.length<2 || stagesRequested(request) || separate.test(request)) return false;
  const [first,...tail]=plan.tasks;
  if (first.type==='writing'||first.type==='testing'||first.dependsOn.length) return false;
  const done=new Set([first.id]);
  for (const t of tail) {
    if (!t.dependsOn.length || t.dependsOn.some(id=>!done.has(id)) ||
        (t.type!=='testing' && !(t.type==='writing' && /用法|使用|示例|说明|文档|readme|usage|documentation|examples?/i.test(t.title+' '+t.instructions))) ||
        separate.test(t.title+' '+t.instructions)) return false;
    done.add(t.id);
  }
  return true;
}
