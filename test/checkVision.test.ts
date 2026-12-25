import { describe, expect, it, vi } from 'vitest';
import type { Observation } from '../desktop/electron/checks/contract.js';
import { compareScreenshots, parseVision, visionPrompt, visualChecks } from '../desktop/electron/checks/vision.js';

function page(partial: Partial<Observation> = {}): Observation {
  return {
    title: '记账',
    text: '本周记录',
    controls: [],
    media: 0,
    sensitive: false,
    width: 390,
    height: 730,
    scrollWidth: 390,
    scrollHeight: 920,
    brokenImages: 0,
    covered: 0,
    clipped: 0,
    lowContrast: 0,
    ...partial,
  };
}

describe('visual checks', () => {
  it('locates the first visible issue using geometry and fixed labels only', () => {
    const hint = { element: 'button' as const, x: 310, y: 80 };
    const sample = page({ covered: 1, clipped: 2, layoutHints: { covered: hint, clipped: {element:'text', x:10, y:630} } });
    const report = (p: Observation) => visualChecks(p).map(step => step.detail).join(' ');
    expect(report(sample)).toContain('390×730 视口右上，按钮中心约在 (310, 80)');
    expect(report(sample)).toContain('左下，文字中心约在 (10, 630)');
    expect(report({...sample, sensitive:true})).not.toContain('示例位于');
    for (const bad of [{...hint, x:-1}, {...hint, y:730}, {...hint, x:Infinity}, {...hint, element:'secret123'}]) {
      expect(report({...sample, layoutHints:{covered:bad} as Observation['layoutHints']})).not.toMatch(/示例位于|secret123/);
    }
  });

  it('does not treat vertical scrolling or a rounding pixel as overflow', () => {
    const steps = visualChecks(page({ scrollWidth: 391 }));
    expect(steps).toHaveLength(6);
    for (const step of steps) expect(step).toMatchObject({ state: 'passed', kind: 'visual' });
  });

  it('treats empty content as a warning, allowing images, canvas or controls without text', () => {
    expect(visualChecks(page({ text: '\u200b \n' }))[0].state).toBe('attention');
    expect(visualChecks(page({ text: '', media: 1 }))[0].state).toBe('passed');
    expect(visualChecks(page({ text: '', controls: [{ id: 1, name: '查找', role: 'button' }] }))[0].state).toBe(
      'passed',
    );
  });

  it('separates broken images from layout heuristics and never repeats page data', () => {
    const steps = visualChecks(
      page({
        text: 'secret123',
        title: 'secret123',
        sensitive: true,
        controls: [{ id: 1, name: 'secret123', role: 'input', value: 'secret123' }],
        scrollWidth: 480,
        brokenImages: 3,
        covered: 2,
        clipped: 1,
        lowContrast: 1,
      }),
    );
    expect(steps.filter((s) => s.state === 'failed')).toEqual([
      expect.objectContaining({ title: '图片加载', detail: expect.stringContaining('3 张') }),
    ]);
    expect(steps.filter((s) => s.state === 'attention')).toHaveLength(4);
    expect(steps[1].detail).toContain('90 像素');
    expect(JSON.stringify(steps)).not.toContain('secret123');
  });

  it('never interprets missing, non-finite or malformed metrics as successful checks', () => {
    const steps = visualChecks(
      page({
        width: 0,
        brokenImages: undefined,
        covered: -1,
        clipped: Infinity,
        lowContrast: NaN,
      }),
    );
    for (const step of steps) expect(step.state).toBe('skipped');
  });
});

describe('visual model boundary', () => {
  it('limits the goal to a single quoted data field and redacts common credentials and paths', () => {
    for (const data of [
      '/Users/hidden123/mine',
      'C:\\Users\\hidden123',
      'https://example.com/hidden123?x=3',
      'abc+hidden123@example.com',
      'token=hidden123',
      'sk-hidden123',
      'Bearer hidden123',
      '密码 hidden123',
      '-----BEGIN RSA PRIVATE KEY-----\nhidden123',
    ]) {
      const prompt = visionPrompt('深色模式\n"' + data);
      expect(prompt).toContain('深色模式');
      expect(prompt).not.toContain('hidden123');
      expect(JSON.parse(prompt.split('参考目标 ')[1])).toMatch(/^深色模式 "/);
    }
    expect(visionPrompt('超'.repeat(9000))).toHaveLength(visionPrompt('超'.repeat(320)).length);
  });

  it('only reports a visual conclusion when no issue is seen', () => {
    expect(parseVision('["clear"]')).toEqual([
      expect.objectContaining({
        kind: 'model',
        state: 'passed',
        detail: expect.stringContaining('未验证功能'),
      }),
    ]);
    expect(parseVision('["uncertain"]')[0].state).toBe('attention');
  });

  it('parses a complete fenced JSON report and deduplicates findings without trusting model text', () => {
    const defect = ['top-left', 'button', 'overlap'];
    const rows = [defect, defect, ['whole', 'page', 'goal']];
    const fence = '\x60\x60\x60';
    const steps = parseVision(fence + 'JSON\r\n' + JSON.stringify(rows) + '\r\n' + fence);
    expect(steps).toHaveLength(2);
    expect(steps[0].detail).toMatch(/左上.*按钮.*重叠/);
    expect(steps[1].detail).toContain('预期外观');
    for (const step of steps) expect(step).toMatchObject({ state: 'attention', kind: 'model' });
  });

  it('rejects invalid, mixed, injected, pathological and excessive output as a whole', () => {
    for (const value of [
      '[]',
      '',
      'null',
      '["clear"] callTool()',
      'Caution\n["clear"]',
      '["clear","uncertain"]',
      '{"state":"passed","shot":"do-not-copy"}',
      '[["left","button","constructor"]]',
      '[["__proto__","button","overlap"]]',
      '[["left","button","overlap"],["left","do-not-copy","goal"]]',
      '[["left","form","clipped",{"detail":"do-not-copy"}]]',
      '[["left","form",["clipped"]]]',
      JSON.stringify(Array(7).fill(['center', 'text', 'contrast'])),
      ' '.repeat(4097) + '["clear"]',
    ]) {
      const steps = parseVision(value);
      expect(steps).toEqual([expect.objectContaining({ state: 'skipped', kind: 'model' })]);
      expect(JSON.stringify(steps)).not.toContain('do-not-copy');
    }
  });
});

describe('same-device screenshots', () => {
  const frame = (w: number, h: number, pixels: number[]) => ({
    getSize: () => ({ width: w, height: h }),
    toBitmap: vi.fn(() => Buffer.from(pixels)),
  });

  it('counts changed pixels once, regardless of the number of changed channels', () => {
    const a = frame(2, 1, [0, 0, 0, 255, 30, 30, 30, 255]);
    const b = frame(2, 1, [0, 0, 0, 255, 100, 100, 100, 255]);
    expect(compareScreenshots(a, a)).toEqual({ changedPixels: 0, totalPixels: 2 });
    expect(compareScreenshots(a, b)).toEqual({ changedPixels: 1, totalPixels: 2 });
  });

  it('does not compare incompatible, incomplete, or oversized captures', () => {
    const big = frame(4096, 4096, []);
    expect(compareScreenshots(big, big)).toBeUndefined();
    expect(big.toBitmap).not.toHaveBeenCalled();
    expect(compareScreenshots(frame(3, 2, []), frame(2, 3, []))).toBeUndefined();
    expect(compareScreenshots(frame(1, 1, [1]), frame(1, 1, [1]))).toBeUndefined();
  });
});
