const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const words = new Intl.Segmenter('zh', { granularity: 'word' });

export function sessionTitle(prompt: string, limit = 45): string {
  limit = Math.floor(limit);
  if (!(limit > 0)) return '';

  // Later lines can contain quoted file contents.
  const line = prompt.trimStart().split(/[\r\n\u2028\u2029]/, 1)[0].trimEnd().replace(/\s+/g, ' ');
  if (line.length <= limit) return line;

  let sentence = 0;
  let clause = 0;
  let end = 0;
  for (const { index, segment } of graphemes.segment(line)) {
    const next = index + segment.length;
    if (next > limit) break;
    if (/[。！？；]/.test(segment) || (/[.!?;]/.test(segment) && line[next] === ' ')) sentence = next;
    if (/[，、：]/.test(segment) || (segment === ',' && line[next] === ' ')) clause = index;
    if (next < limit) end = next; // Reserve one UTF-16 code unit for the ellipsis.
  }
  if (sentence) return line.slice(0, sentence);
  if (clause) return line.slice(0, clause).trimEnd() + '…';

  // Word segmentation would split paths at slashes and file names at dots.
  const tokens = /([`"'])(.+?)\1|[^ ，。！？；、：`"']+/gu;
  for (const match of line.matchAll(tokens)) {
    const [token, , quoted] = match;
    if (match.index >= end) break;
    if (match.index + token.length <= end || !/[./\\]/.test(token)) continue;
    const prefix = line.slice(0, match.index);
    const name = (quoted ?? token).split(/[\\/]/).at(-1);
    return name && prefix.length + name.length <= limit ? prefix + name : prefix.trimEnd() + '…';
  }

  const word = words.segment(line).containing(end)!;
  if (word.isWordLike && word.index > 0) end = word.index;
  return line.slice(0, end).trimEnd() + '…';
}
