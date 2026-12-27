/** Shared allowlist for local measurement and bounded model feedback. */
export const viewSizes = [
  [320, 568], [375, 667], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900],
] as const;

const labels = new Set(viewSizes.flatMap(([w, h]) => [w + '×' + h + ' 浅', w + '×' + h + ' 深']));

export function overflowEvidence(detail: string): string {
  const prefix = '横向溢出 · ';
  if (!detail.startsWith(prefix)) return '';
  const results = new Map<string, number>();
  for (const row of detail.slice(prefix.length).split('、')) {
    // Older records contain no pixel count. Never quote unvalidated text.
    const match = /^(\d{3,4}×\d{3,4} [浅深])(?: ([1-9]\d{0,4}) 像素)?$/.exec(row);
    if (!match || !labels.has(match[1]) || results.has(match[1])) return '';
    results.set(match[1], Number(match[2] ?? 0));
  }
  const top = [...results].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const examples = top.map(([label, px]) => px ? label + ' ' + px + ' 像素' : label);
  if (results.size > top.length) examples.push('另 ' + (results.size - top.length) + ' 组');
  return examples.join('、');
}
