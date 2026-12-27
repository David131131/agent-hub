import type { Check } from '../../../src/core/verification.js';
import type { Control, Observation } from '../checks/contract.js';

export const sizes = [
  [320, 568], [375, 667], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900],
] as const;
export const views = sizes.flatMap(([width, height]) => [false, true].map(dark => ({ width, height, dark })));

type View = (typeof views)[number];
export type Sample = {
  width: number;
  height: number;
  dark: boolean;
  broken: number;
  pending: number;
  external: number;
};

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

// A title change alone is not proof of playback. Only ask the probe to
// interact with the exact, unambiguous native button it most recently saw.
export function playerButton(controls: Control[], playing: boolean) {
  const pattern = playing ? /^(?:⏸\s*)?(?:暂停(?:播放)?|pause)$/i : /^(?:[▶▷]\s*)?(?:播放(?:音乐|音频)?|开始播放|play)$/i;
  const matched = controls.filter(c => c.role === 'button' && c.type === 'button' && pattern.test(c.name));
  const button = matched[0];
  if (matched.length === 1 && !button.disabled && button.sensitive === false && !button.href) return button.id;
}

export class Findings {
  private readonly seen = new Set<View>();
  private readonly overflow: string[] = [];
  private readonly broken: string[] = [];
  private uncertain = false;
  private incomplete = false;
  private hints = false;

  add(view: View, page: Observation, sample: Sample) {
    if (this.seen.has(view) || !views.includes(view)) return;
    if (page.sensitive || page.width !== view.width || page.height !== view.height ||
      sample.width !== view.width || sample.height !== view.height || sample.dark !== view.dark ||
      !count(page.scrollWidth) || !page.scrollWidth) return;
    this.seen.add(view);
    const label = view.width + '×' + view.height + (view.dark ? ' 深' : ' 浅');
    if (page.scrollWidth > view.width + 1) this.overflow.push(label);
    if (!/[^\s\p{Cf}]/u.test(page.text) && !page.controls.length && !page.media) this.uncertain = true;
    if (page.clipped || page.covered || page.lowContrast) this.hints = true;
    if (![sample.broken, sample.pending, sample.external].every(count) || sample.pending || sample.external)
      this.incomplete = true;
    if (count(sample.broken) && sample.broken) this.broken.push(label);
  }

  check(uncaught: boolean, consoleError: boolean, restricted: boolean): Check[] {
    const complete = this.seen.size === views.length;
    const scope = complete ? '7 种视口、浅深两色' : '仅核对 ' + this.seen.size + '/14 组视口与主题';
    const layout: Check = {
      name: '页面验收 · 布局',
      state: this.overflow.length ? 'failed' : this.uncertain || !complete ? 'skipped' : 'passed',
      detail: this.overflow.length ? '横向溢出 · ' + this.overflow.join('、') :
        scope + (this.uncertain ? ' · 部分页面未检测到可见内容' : ' · 仅抽查横向尺寸') +
          (this.hints ? ' · 请目测裁切、遮挡与对比度' : ' · 视觉效果需人工核对'),
    };
    const resources: Check = {
      name: '页面验收 · 资源',
      state: this.broken.length ? 'failed' : this.incomplete || restricted || !complete ? 'skipped' : 'passed',
      detail: this.broken.length ? '图片加载失败 · ' + this.broken.join('、') :
        this.incomplete || restricted || !complete ? '部分资源加载受限或未完成，未核实外链。' : '抽查期间未发现本地图片加载失败。',
    };
    const logs: Check = {
      name: '页面验收 · 控制台',
      state: uncaught ? 'failed' : consoleError || !complete ? 'skipped' : 'passed',
      detail: uncaught ? '页面脚本错误 · 检测到未捕获异常' :
        consoleError ? '页面报告了错误，原因需要人工核对。' :
        complete ? '抽查期间未检测到控制台错误。' : '未完成全部页面抽查。',
    };
    return [layout, resources, logs];
  }
}
