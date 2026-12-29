import { tr } from '../../i18n/index.js';
import type { Check, Delivery } from '../../shared/types.js';
import type { WorkRound } from '../../shared/workSessions.js';

const conditions =
  /条件|例外|前提|仅当|才(?:能|可|会|生效)|只在|只有|除非|依赖于|如果|否则|但|仍需|还需|必须|尚待|须先|\b(?:if|unless|except|however|but|only|without|required)\b/i;
const hazards =
  /删除|删掉|清空|清除|擦除|备份|覆盖|丢失|损失|不可逆|撤销|回退|回滚|恢复|泄露|敏感|私密|密钥|密码|隐私|上传|发送|外发|共享|转交|付费|收费|扣费|计费|费用|额度|预算|消耗|扣款|\b(?:delet\w*|eras(?:e|ed|ing)|backups?|back up|overwrit\w*|irreversible|los[st]|undo|upload\w*|shar(?:e[ds]?|ing)|send\w*|sent|secrets?|private|credentials?|expos\w*|payment|pay|charg\w*|costs?|billing|budget)\b/i;
const problems =
  /未|没有|不(?:能|可|会|支持|完整|确定|包括|符合|生效|成功|通过|足)|还没|仍有|还差|并没|待补|错误|失败|异常|没能|无法|跳过|限制|风险|警告|阻塞|中断|停止|取消|待办|冲突|登录|授权|权限|确认|批准|协助|需要你|请你|请先|请提供|请在|下一步|[?？]|\b(?:incomplete|no|never|didn['’]t|won['’]t|couldn['’]t|errors?|fail(?:ed|ure)?|unable|cannot|can't|blocked|denied|permissions?|approv(?:al|e|ed)|authori[sz](?:e|ed|ation)|consent|confirm(?:ation)?|question|please|warning|risk|skipped|not|unverified|pending|login|sign in|next steps?)\b/i;
const milestone =
  /已加入|已完成|已实现|已增加|已修复|已支持|已添加|交付结果|最终|修复了|完成了|已更新|测试通过|检查通过|\b(?:implemented|completed|fixed|delivered|passed)\b/i;
export const code =
  /(?:^|\n)[ \t]*(?:```|~~~|\$ |>|\||(?:export |import |function |const |def |class )\w)|(?:^|\n)(?: {4}|\t)\S/;
const heading = /^(?:#{1,6}\s+|\*\*)([^*]{1,64}?)(?:\*\*)?[：:]?$/;
const important =
  /条件|例外|待办|不支持|未解决|未覆盖|待验证|还没做|未完成|下一步|问题|风险|错误|失败|协助|确认|权限|注意|待处理|阻塞|限制|未验证|warning|issue|next step|todo|error|fail|risk/i;
const resultHeading = /做了什么|最终|交付|完成内容|改动摘要|工作总结|修改内容|结果摘要|总结|summary|result/i;

export function caution(line: string) {
  return conditions.test(line) || hazards.test(line) || problems.test(line) || important.test(line);
}

export function continues(line: string) {
  return /[：:，,、]$/.test(line) || (conditions.test(line) && !/[。！？.!?]$/.test(line));
}

// Prefer verbatim delivery lines. Never infer success, splice sentences or summarize ordinary chat.
export function excerpt(text: string) {
  if (text.length <= 320 || code.test(text)) return;
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const notices: string[] = [];
  let result = '';
  let milestoneLine = '';
  let context = false;
  let section = '';
  for (const line of lines) {
    const title = heading.exec(line);
    if (title) {
      section = title[1];
      if (milestone.test(section) && !caution(section)) milestoneLine = line;
      if (caution(section)) notices.push(line);
      context = false;
      continue;
    }
    const notice = caution(section) || caution(line) || context;
    if (notice) {
      notices.push(line);
      // An instruction or diagnosis can follow a label on the next line.
      context = continues(line);
    } else if (resultHeading.test(section) && (!result || (/最终|交付结果/.test(section) && milestone.test(line))))
      result = line;
    else if (milestone.test(line)) milestoneLine = line;
  }
  const lead = result || milestoneLine;
  if (!lead && notices.length === 0) return;
  const brief = [lead, ...notices]
    .filter(Boolean)
    .map((line) => line.replace(/^#{1,6}\s+(.+)$/, '**$1**'))
    .join('\n')
    .replace(/^\*\*(还没做什么[^\n*]*|建议下一步|下一步|存在的问题)\*\*\n(?:[-*]\s+)?/gm, '**$1**　');
  if (brief && brief.length <= 640 && brief.length + 80 < text.length) return brief;
}

export function instructionPreview(text: string) {
  if (text.length <= 280 && text.split('\n', 8).length < 8) return;
  const first = text.split(/\r?\n/, 1)[0].trim();
  const tail = first.length > 96 ? '…' : '';
  return first.slice(0, 96).replace(/[\uD800-\uDBFF]$/, '') + tail;
}

export function checkCounts(checks: Check[]) {
  const counts = { passed: 0, failed: 0, skipped: 0, existing: 0 };
  for (const c of checks) counts[c.state]++;
  return counts;
}

export function deliveryNext(d: Delivery) {
  if (d.outcome === 'reverted' || d.outcome === 'discarded') return;
  if (d.outcome === 'interrupted') return tr("先核对保留的文件和未完成任务，再决定是否继续。");
  if (d.outcome === 'cancelled') return tr("核对取消前已产生的改动。");
  if (d.reviewTaskIds?.length) return tr("先核对未合入的任务和保留的分支。");
  if (d.verification.status === 'failed' || d.outcome === 'failed') return tr("查看失败原因，修正后重新验证。");
  if (d.outcome === 'partial' || d.comparison?.incomplete) return tr("核对未完成的任务及可交付的改动。");
  if (d.verification.status !== 'passed') return tr("先核对缺少的检查并手动验证。");
  if (d.outcome === 'pending') return tr("审阅差异，再决定是否采纳到项目。");
  if (d.published) return tr("在当前项目中试用并确认效果。");
  return tr("查看本轮成果，核对实际工作目录。");
}

export function roundNext(r: WorkRound, currentCandidate: boolean) {
  if (r.phase === 'failed' || (r.phase === 'pending' && r.verification === 'failed'))
    return tr("先查看失败记录，再决定是否继续修正。");
  if (!currentCandidate || r.phase !== 'pending') return;
  if (!r.canReview) return tr("当前候选暂不可审阅，请核对工作版本。");
  return r.verification === 'passed' ? tr("审阅差异后决定是否采纳。") : tr("检查尚不完整，请先核对候选版本。");
}
