import type { Check } from '../../../src/core/verification.js';
import { allViews, collapsedImage, obstructedPlayer, viewSizes } from '../../../src/core/verification914/viewport.js';
import type { Control, Observation } from '../checks/contract.js';

export const views = viewSizes.flatMap(([width, height]) => [false, true].map(dark => ({ width, height, dark })));

type View = (typeof views)[number];
export type Sample = {
  width: number;
  height: number;
  dark: boolean;
  broken: number;
  collapsed?: boolean;
  obstructed?: boolean;
  pending: number;
  external: number;
};

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

// A title change alone is not proof of playback. Only ask the probe to
// interact with the exact, unambiguous native button it most recently saw.
export function playerButton(controls: Control[], playing: boolean) {
  const pattern = playing ? /^(?:⏸\s*)?(?:暂停(?:播放)?|pause)$/i : /^(?:[▶▷]\s*)?(?:播放(?:音乐|音频)?|开始播放|play)$/i;
  const matched = controls.filter(c => pattern.test(c.name));
  const button = matched[0];
  if (matched.length === 1 && button.type === 'button' && button.role === 'button' &&
      !button.disabled && button.sensitive === false && !button.href) return button.id;
}

export class Findings {
  private readonly seen = new Set<View>();
  private readonly overflow: string[] = [];
  private readonly broken: string[] = [];
  private readonly collapsed: string[] = [];
  private readonly obstructed: string[] = [];
  private uncertain = false;
  private incomplete = false;
  private hints = false;
  hasPlayer = false;

  add(view: View, page: Observation, sample: Sample) {
    if (this.seen.has(view) || !views.includes(view)) return;
    if (page.sensitive || page.width !== view.width || page.height !== view.height ||
      sample.width !== view.width || sample.height !== view.height || sample.dark !== view.dark ||
      !count(page.scrollWidth) || !page.scrollWidth) return;
    this.seen.add(view);
    if (playerButton(page.controls, false)) this.hasPlayer = true;
    const label = view.width + '×' + view.height + (view.dark ? ' 深' : ' 浅');
    if (sample.obstructed) this.obstructed.push(label);
    if (sample.collapsed) this.collapsed.push(label);
    const extra = page.scrollWidth - view.width;
    if (extra > 1) this.overflow.push(label + (extra < 100_000 ? ' ' + extra + ' 像素' : ''));
    if (!/[^\s\p{Cf}]/u.test(page.text) && !page.controls.length && !page.media) this.uncertain = true;
    if (page.clipped || page.covered || page.lowContrast) this.hints = true;
    if (![sample.broken, sample.pending, sample.external].every(count) || sample.pending || sample.external)
      this.incomplete = true;
    if (count(sample.broken) && sample.broken) this.broken.push(label);
  }

  check(uncaught: boolean, consoleError: boolean, restricted: boolean, deniedLocal = false): Check[] {
    const complete = this.seen.size === views.length;
    const scope = complete ? allViews : '仅核对 ' + this.seen.size + '/14 组视口与主题';
    const affected = (labels: string[]) => labels.length === views.length ? scope : labels.join('、');
    const layout: Check = {
      name: '页面验收 · 布局',
      state: this.overflow.length ? 'failed' : this.uncertain || this.collapsed.length || !complete ? 'skipped' : 'passed',
      detail: this.overflow.length ? '横向溢出 · ' + this.overflow.join('、') :
        this.collapsed.length ? collapsedImage + ' · ' + affected(this.collapsed) :
        scope + (this.uncertain ? ' · 部分页面未检测到可见内容' : ' · 仅抽查横向尺寸') +
          (this.hints ? ' · 请目测裁切、遮挡与对比度' : ' · 视觉效果需人工核对'),
    };
    const broken = this.broken.length && !deniedLocal;
    const partial = this.incomplete || restricted || deniedLocal || !complete;
    const resources: Check = {
      name: '页面验收 · 资源',
      state: broken ? 'failed' : partial ? 'skipped' : 'passed',
      detail: broken ? '图片加载失败 · ' + affected(this.broken) :
        partial ? '部分资源加载受限或未完成，未核实外链。' : '抽查期间未发现本地图片加载失败。',
    };
    const logs: Check = {
      name: '页面验收 · 控制台',
      state: uncaught ? 'failed' : consoleError || !complete ? 'skipped' : 'passed',
      detail: uncaught ? '页面脚本错误 · 检测到未捕获异常' :
        consoleError ? '页面报告了错误，原因需要人工核对。' :
        complete ? '抽查期间未检测到控制台错误。' : '未完成全部页面抽查。',
    };
    const checks = [layout, resources, logs];
    if (this.obstructed.length) checks.push({
      name: '页面验收 · 遮挡', state: 'skipped',
      detail: obstructedPlayer + ' · ' + affected(this.obstructed),
    });
    return checks;
  }
}
