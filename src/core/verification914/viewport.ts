/** Shared allowlist for local measurement and bounded model feedback. */
export const viewSizes = [
  [320, 568], [375, 667], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900],
] as const;

const labels = new Set(viewSizes.flatMap(([w, h]) => [w + '×' + h + ' 浅', w + '×' + h + ' 深']));

export const collapsedImage = '大图已加载但显示宽度或高度为零，请核对布局';
export const obstructedPlayer = '播放按钮被遮挡，请核对点击区域';
export const allViews = '7 种视口、浅深两色';
export const unverifiedPlayer = '无法确认播放器可安全操作，已跳过自动交互。请手动核对播放、暂停和音量。';
export const uncertainStation = '无法从页面读数确认当前频道。请手动切换频道，核对显示与声音。';

/** Allow only the host's fixed findings and the exact measured sizes.
 * Arbitrary console output, DOM text and paths never enter a repair prompt. */
export function layoutHint(name: string, detail: string) {
  const reason = name === '页面验收 · 布局' ? collapsedImage : name === '页面验收 · 遮挡' ? obstructedPlayer : undefined;
  if (!reason || !detail.startsWith(reason + ' · ') || detail.length > 512) return;
  const rest = detail.slice(reason.length + 3);
  if (rest === allViews) return { reason, views: [allViews] };
  const views = rest.split('、');
  if (views.length <= labels.size && new Set(views).size === views.length && views.every(v => labels.has(v)))
    return { reason, views };
}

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
