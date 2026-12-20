// Extract only from the supplied text. Never reuse a digest across projects,
// requests, recipients or recovery attempts.
export const constraint = /必须|务必|禁止|严禁|不要|不得|不能|不可|不允许|保留|保持|仅限|只(?:改|能|允许)|约束|验收|风险|未完成|未验证|未通过|失败|错误|注意|记住|\b(?:must|never|avoid|keep|only|do not|don't|required|constraints?|acceptance|risks?|unverified|failed)\b/i;

function edges(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit < 3) return '…'.slice(0, Math.max(0, limit));
  const head = Math.ceil((limit - 1) * 0.6);
  return text.slice(0, head) + '…' + text.slice(text.length + head + 1 - limit);
}

// Keep source order and signal gaps. Spend part of the budget on middle lines
// with explicit requirements instead of silently clipping them at the end.
export function excerpt(text: string, limit: number): string {
  if (text.length <= limit || limit < 40) return edges(text, limit);
  const lines = text.split(/\r?\n|(?<=[。！？])/);
  const important = lines.slice(1, -1).filter((line) =>
    constraint.test(line) || /^(?:交接约定|接口|入口)[：:]/.test(line));
  if (!important.length) return edges(text, limit);
  const body = edges(important.join('\n'), Math.floor(limit * 0.6));
  const head = Math.floor((limit - body.length - 6) * 0.6);
  const tail = limit - body.length - 6 - head;
  const start = text.indexOf(important[0]);
  const end = text.lastIndexOf(important[important.length - 1]) + important[important.length - 1].length;
  return text.slice(0, Math.min(start, head)) + '\n…\n' + body + '\n…\n' + text.slice(Math.max(end, text.length - tail));
}

// The worker protocol ends with a short structured report. Drop long progress
// logs before that report, but retain warnings and multi-line contracts.
export function reportExcerpt(text: string, limit: number, hasFiles: boolean) {
  const lines = text.trim().split(/\r?\n/);
  const report = lines.findIndex((line) => /^(?:做了什么|交接约定|接口|入口)[：:]/.test(line.trim()));
  const selected = lines.filter((line, i) =>
    (!hasFiles || !/^(?:改动的文件|修改文件)[：:]/.test(line.trim())) &&
    (text.length <= limit || i >= report || constraint.test(line)));
  return excerpt(selected.join('\n').trim(), limit);
}
