import { describe, expect, it } from 'vitest';
import type { Control, Observation } from '../desktop/electron/checks/contract.js';
import { Findings, playerButton, views, type Sample } from '../desktop/electron/batch914/results.js';
import { channelTarget, sameStations, type Station } from '../desktop/electron/batch914/channels.js';
import { verificationFeedback } from '../src/core/verification.js';

type Adjust = (page: Observation, sample: Sample, index: number) => void;

function measure(adjust?: Adjust) {
  const report = new Findings();
  for (const [index, view] of views.entries()) {
    const page: Observation = {
      text: 'private-value', title: 'fixture-secret', controls: [], width: view.width, height: view.height,
      scrollWidth: view.width, scrollHeight: view.height, brokenImages: 0, clipped: 0, covered: 0,
      lowContrast: 0, media: 0, sensitive: false,
    };
    const sample = { ...view, broken: 0, pending: 0, external: 0 };
    adjust?.(page, sample, index);
    report.add(view, page, sample);
    // A second observation of a previous size cannot cover another size.
    report.add(view, page, sample);
  }
  return report;
}

describe('local batch evidence', () => {
  it('reports the measured scope without promising a visual pass', () => {
    expect(views).toHaveLength(14);
    for (const dark of [true, false]) {
      expect(new Set(views.filter(x => x.dark === dark).map(x => x.width)).size).toBe(7);
    }
    const checks = measure().check(false, false, false);
    expect(checks.map(c => c.state)).toEqual(['passed', 'passed', 'passed']);
    expect(checks[0].detail).toMatch(/7 种视口.*仅抽查横向尺寸.*人工核对/);
  });

  it('separates loaded images from collapsed layout and prioritizes proven defects', () => {
    const report = measure((page, sample, index) => { sample.collapsed = index === 0; });
    const [layout, resources] = report.check(false, false, false);
    expect(layout).toMatchObject({ state: 'skipped', detail: expect.stringContaining('320×568 浅') });
    expect(resources.state).toBe('passed');
    const failed = measure((page, sample) => {
      sample.collapsed = true;
      sample.broken = 1;
      page.scrollWidth += 12;
    }).check(false, false, false);
    expect(failed.slice(0, 2).map(x => x.state)).toEqual(['failed', 'failed']);
  });

  const mismatches: Record<string, Adjust> = {
    'wrong appearance': (_, s) => { s.dark = !s.dark; },
    'wrong dimensions': p => { p.width++; },
    'wrong sampling viewport': (_, s) => { s.height--; },
    'sensitive page': p => { p.sensitive = true; },
    'invalid scroll width': p => { p.scrollWidth = NaN; },
  };
  for (const [name, alter] of Object.entries(mismatches)) {
    it('refuses a complete pass for ' + name, () => {
      const checks = measure((p,s,i) => { if (i === 5) alter(p,s,i); }).check(false, false, false);
      expect(checks.every(c => c.state === 'skipped')).toBe(true);
      expect(checks[0].detail).toContain('13/14');
    });
  }

  it('distinguishes a blank page from actual measured failures', () => {
    const [layout] = measure(p => { p.text = '  \u200b'; }).check(false, false, false);
    expect(layout.state).toBe('skipped');
    expect(layout.detail).toContain('未检测到可见内容');
  });

  it('retains simultaneous narrow dark overflow, failed image and real exception without any page text', () => {
    const checks = measure((p,s,i) => {
      if (i === 1) p.scrollWidth += 2;
      if (i === 4) s.broken = 1;
    }).check(true, true, false);
    expect(checks.every(c => c.state === 'failed')).toBe(true);
    expect(checks[0].detail).toBe('横向溢出 · 320×568 深 2 像素');
    expect(checks[1].detail).toBe('图片加载失败 · 390×844 浅');
    expect(JSON.stringify(checks)).not.toMatch(/private-value|fixture-secret/);
    const summary = verificationFeedback(checks);
    expect(summary).toMatch(/失败 3/);
    expect(summary).toContain('页面验收 · 布局 横向溢出 320×568 深 2 像素');
    expect(summary).toContain('页面验收 · 资源 图片加载失败');
    expect(summary).toContain('页面验收 · 控制台 页面脚本错误');
  });

  it('reports specific viewports for a covered player without adding a click or copying untrusted text', () => {
    const checks = measure((_, sample, i) => { sample.obstructed = i < 4; }).check(false, false, false);
    const gap = checks.at(-1)!;
    expect(gap).toMatchObject({ name: '页面验收 · 遮挡', state: 'skipped' });
    expect(verificationFeedback(checks)).toContain('播放按钮被遮挡，请核对点击区域 320×568 浅、320×568 深、375×667 浅、另 1 组');
    for (const detail of [gap.detail+'、私密内容', gap.detail+'、320×568 浅', gap.detail+'、393×870 深'])
      expect(verificationFeedback([{ ...gap, detail }])).not.toMatch(/私密内容|320×568|393×870/);
    const [layout] = measure((_, sample) => { sample.collapsed = true; }).check(false, false, false);
    expect(verificationFeedback([layout])).toContain('大图已加载但显示宽度或高度为零，请核对布局 7 种视口、浅深两色');
  });

  it('keeps only fixed image evidence and ranks up to three known viewports by overflow', () => {
    const [layout] = measure((p, _, i) => { p.scrollWidth += 2 + i; }).check(false, false, false);
    const feedback = verificationFeedback([
      { name: '新图原件', state: 'failed', detail: '未在候选文件中找到本次要求的原图' },
      { name: '新图原件', state: 'skipped', detail: '无法核对候选中的图片原件' },
      { name: '新图原件', state: 'passed', detail: 'ignored' },
      layout,
    ]);
    expect(feedback).toContain('失败 新图原件 未在候选文件中找到本次要求的原图');
    expect(feedback).toContain('缺项 新图原件 无法核对候选中的图片原件');
    expect(feedback).toContain('1440×900 深 15 像素、1440×900 浅 14 像素、1024×768 深 13 像素、另 11 组');
    expect(feedback).not.toContain('ignored');
  });

  it('rejects spoofed measurements and arbitrary logs but accepts older viewport-only evidence', () => {
    const summary = verificationFeedback([
      { name: '新图原件', state: 'failed', detail: '未在候选文件中找到本次要求的原图 /private/image.png' },
      ...['999×999 深 2 像素', '320×568 深 888888 像素', '375×667 浅 5 像素 private',
        '390×844 浅、390×844 浅', '1024×768 深'].map(row => ({
        name: '页面验收 · 布局', state: 'failed' as const, detail: '横向溢出 · ' + row,
      })),
    ]);
    expect(summary).toContain('横向溢出 1024×768 深');
    expect(summary).not.toMatch(/999|320|888888|375|private|390|未在候选|image/);
  });

  it('keeps environment restrictions, DOM heuristics and page-authored logs out of automatic repair', () => {
    const checks = measure((p, s) => {
      p.clipped = p.covered = p.lowContrast = 1;
      s.external = s.pending = 1;
    }).check(false, true, true);
    expect(checks.map(c => c.state)).toEqual(['passed','skipped','skipped']);
    expect(checks[0].detail).toContain('目测');
    const denied = measure((_, s) => { s.broken = 1; }).check(false, false, false, true);
    expect(denied[1].state).toBe('skipped');
  });
});

describe('restricted playback controls', () => {
  const play: Control = { id: 3, name: '播放', type: 'button', role: 'button', sensitive: false };
  it('recognises only an exact play or pause action', () => {
    expect(playerButton([play], false)).toBe(3);
    expect(playerButton([play], true)).toBeUndefined();
    expect(playerButton([{ ...play, name: '⏸ 暂停播放' }], true)).toBe(3);
    expect(playerButton([{ ...play, name: 'Play' }], false)).toBe(3);
  });
  it('skips ambiguous, unsafe and non-button targets', () => {
    expect(playerButton([play, { ...play, id: 4, role: 'link' }], false)).toBeUndefined();
    for (const changed of [
      { sensitive: true }, { sensitive: undefined }, { name: '播放并分享' }, { name: 'play next' },
      { disabled: true }, { href: '/music' }, { type: 'submit' }, { type: undefined }, { role: 'link' },
    ]) expect(playerButton([{ ...play, ...changed }], false)).toBeUndefined();
  });
});

describe('offline station switching', () => {
  function choice(current = 0, role = 'tab', type = 'button'): Station {
    return {
      current, confirmed: true,
      choices: ['河畔', '山谷'].map((name, i) => ({ role, name, type, selected: current === i })),
    };
  }
  function observation(state: Station): Observation {
    return {
      text: '频道', title: '', width: 800, height: 600, scrollWidth: 800, scrollHeight: 600,
      brokenImages: 0, clipped: 0, covered: 0, lowContrast: 0, media: 0, sensitive: false,
      controls: state.choices.map(({ role, type, name, selected }, i) => ({
        id: i + 1, role, type, name, sensitive: false,
        checked: role === 'radio' ? selected : undefined, selected: role === 'tab' ? selected : undefined,
      })),
    };
  }
  it('matches the unique fresh tab, radio, or channel button only', () => {
    for (const state of [choice(), choice(0, 'radio', 'radio'), choice(0, 'radio'), choice(0, 'button')]) {
      expect(channelTarget(observation(state), state, 1)).toBe(2);
      expect(channelTarget(observation(state), state, 0)).toBeUndefined();
    }
  });
  it('checks both the selected and next options again before using a probe ID', () => {
    const state = choice();
    for (const index of [0, 1]) {
      for (const changed of [
        { sensitive: true }, { sensitive: undefined }, { disabled: true }, { href: '/payment' },
        { type: 'submit' }, { role: 'link' }, { name: '下载' }, { selected: index !== 0 },
      ]) {
        const page = observation(state);
        Object.assign(page.controls[index], changed);
        expect(channelTarget(page, state, 1)).toBeUndefined();
      }
    }
    const page = observation(state);
    expect(channelTarget({ ...page, sensitive: true }, state, 1)).toBeUndefined();
    page.controls.push({ ...page.controls[1], id: 3 });
    expect(channelTarget(page, state, 1)).toBeUndefined();
    const radio = choice(0, 'radio', 'radio'), stale = observation(radio);
    stale.controls[1].checked = true;
    expect(channelTarget(stale, radio, 1)).toBeUndefined();
  });
  it('rejects a new list, duplicate choice or inconsistent selection during switch or restoration', () => {
    expect(sameStations(choice(), choice(1), 1)).toBe(true);
    expect(sameStations(choice(1), choice(), 0)).toBe(true);
    expect(sameStations(choice(), choice(1, 'button'), 1)).toBe(false);
    expect(sameStations(choice(), choice(), 1)).toBe(false);
    const spoof = choice(1);
    spoof.choices[0].selected = true;
    expect(sameStations(choice(), spoof, 1)).toBe(false);
    const duplicate = choice();
    duplicate.choices[1].name = duplicate.choices[0].name;
    expect(channelTarget(observation(duplicate), duplicate, 1)).toBeUndefined();
  });
});
