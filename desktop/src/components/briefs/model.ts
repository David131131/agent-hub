import type { Check, Delivery } from '../../shared/types.js';
import type { WorkRound } from '../../shared/workSessions.js';

const sensitive = /错误|失败|异常|未完成|未通过|没能|无法|未验证|跳过|未运行|尚未|限制|风险|警告|阻塞|中断|停止|取消|待办|冲突|登录|授权|权限|确认|批准|协助|需要你|请你|[?？]|\b(?:error|failed?|failure|unable|cannot|can't|blocked|permission|approval|confirm|question|please|warning|risk|skipped|not|pending|login|sign in)\b/i;
const code = /(?:^|\n)\s*(?:```|~~~|\$ |>|\||(?:export |import |function |const |def |class )\w)|(?:^|\n)(?: {4}|\t)\S/;
const section = /^(?:#{1,5}\s*|\*\*)(做了什么|分工与改动|还没做什么[^\n]*|建议下一步|下一步|验证结果|改动摘要|完成内容|改动文件|修改内容|测试结果|存在的问题)[\s*：:]*$/;

// Only quote complete lines from a work report. Ordinary conversation never calls this function.
export function excerpt(text:string) {
  if (text.length <= 320 || code.test(text)) return;
  const lines = text.split(/\r?\n/);
  const keep:string[] = [];
  let important=false;
  let first=true;
  let heading='';
  for (const line of lines) {
    const row=line.trim();
    if (!row) continue;
    const match=section.exec(row);
    if (match) {
      important=/还没做|下一步|问题/.test(row);
      heading=row;
      continue;
    }
    if (/^#{1,6}\s/.test(row)) return;
    // Do not separate a warning from its instructions or hide an unrecognized request.
    if (!important && sensitive.test(row) && !first) return;
    if (first || important || keep.length < 3 && keep.join('\n').length+row.length < 165) {
      if (heading) keep.push(heading);
      keep.push(line);
    }
    heading='';
    first=false;
  }
  const brief=keep.join('\n').trim();
  if (brief && brief.length<=480 && brief.length+100 < text.length) return brief;
}

export function checkCounts(checks:Check[]) {
  const counts={passed:0,failed:0,skipped:0,existing:0};
  for (const c of checks) counts[c.state]++;
  return counts;
}

export function deliveryNext(d:Delivery) {
  if (d.outcome==='reverted' || d.outcome==='discarded') return;
  if (d.outcome==='interrupted') return '先核对保留的文件和未完成任务，再决定是否继续。';
  if (d.outcome==='cancelled') return '核对取消前已产生的改动。';
  if (d.reviewTaskIds?.length) return '先核对未合入的任务和保留的分支。';
  if (d.verification.status==='failed' || d.outcome==='failed') return '查看失败原因，修正后重新验证。';
  if (d.outcome==='partial' || d.comparison?.incomplete) return '核对未完成的任务及可交付的改动。';
  if (d.verification.status!=='passed') return '先核对缺少的检查并手动验证。';
  if (d.outcome==='pending') return '审阅差异，再决定是否采纳到项目。';
  if (d.published) return '在当前项目中试用并确认效果。';
  return '查看本轮成果，核对实际工作目录。';
}

export function roundNext(r:WorkRound, currentCandidate:boolean) {
  if (r.phase==='failed' || (r.phase==='pending' && r.verification==='failed'))
    return '先查看失败记录，再决定是否继续修正。';
  if (!currentCandidate || r.phase!=='pending') return;
  if (!r.canReview) return '当前候选暂不可审阅，请核对工作版本。';
  return r.verification==='passed' ? '审阅差异后决定是否采纳。' : '检查尚不完整，请先核对候选版本。';
}
