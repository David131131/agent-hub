import { describe, expect, it } from 'vitest';
import { advanced, button, original, receipt, sameList, target, type Item } from '../desktop/electron/validation915/policy.js';
import type { Scene, List } from '../desktop/electron/validation915/dom.js';
import type { Observation } from '../desktop/electron/checks/contract.js';
import { interactions915 } from '../desktop/src/i18n/interactions915.js';

function sequence(selected = 0): List {
  return { kind:'曲目', names:['甲', '乙', '丙'], visible:['甲', '乙', '丙'], selected, synced:true };
}
function scene(): Scene {
  return { list:sequence(), buttons:[{ name:'下一首' }, {name:'上一首'}], focusVisible:false };
}
function observation(): Observation {
  return { controls: [{id:9, name:'下一首', role:'button', type:'button', sensitive:false}], text:'', title:'',
    width:800, height:600, scrollWidth:800, scrollHeight:600, brokenImages:0, clipped:0, covered:0,
    lowContrast:0, media:0, sensitive:false };
}

describe('extended local evidence', () => {
  it('requires the precise next item and a stable independent display', () => {
    expect(advanced(sequence(), sequence(1))).toBe(true);
    expect(advanced(sequence(2), sequence())).toBe(true);
    expect(advanced(sequence(), sequence())).toBe(false);
    expect(advanced(sequence(), sequence(2))).toBe(false);
    expect(advanced(sequence(), { ...sequence(1), synced:false })).toBe(false);
    expect(advanced(sequence(), { ...sequence(1), names:['甲', '乙', '丁'] })).toBe(false);
    expect(sameList(sequence(), { ...sequence(), kind:'频道' })).toBe(false);
    expect(original(sequence(), { ...sequence(), visible:['甲'] })).toBe(false);
    expect(original(sequence(), { ...sequence(), visible:['乙', '甲', '丙'] })).toBe(false);
  });

  it('checks visible radio frequencies as well as pressed flags', () => {
    const from = { ...sequence(), kind:'频道' as const, frequency:92 };
    const moved = { ...from, selected:1 };
    expect(advanced(from, moved)).toBe(false);
    expect(advanced(from, { ...moved, frequency:undefined })).toBe(false);
    expect(advanced(from, { ...moved, frequency:102 })).toBe(true);
    expect(original(from, { ...from, frequency:102 })).toBe(false);
    const visual = { ...from, drawing:0 };
    expect(advanced(visual, { ...moved, frequency:102, drawing:0 })).toBe(false);
    expect(advanced(visual, { ...moved, frequency:102, drawing:1 })).toBe(true);
    expect(original(visual, { ...from, drawing:1 })).toBe(false);
  });

  it('requires a unique, fresh and safe native control', () => {
    expect(target(observation(), scene(), 'next')).toBe(9);
    for (const changed of [
      {sensitive:true}, {sensitive:undefined}, {role:'link'}, {href:'/pay'}, {type:'submit'},
      {name:'下一首并订阅'}, {name:'下一首\n下载'}, {disabled:true}, {type:undefined},
    ]) {
      const page = observation();
      Object.assign(page.controls[0], changed);
      expect(target(page, scene(), 'next')).toBeUndefined();
    }
    const page = observation();
    page.controls.push({ ...page.controls[0], id:10 });
    expect(target(page, scene(), 'next')).toBeUndefined();
    const changed = scene();
    changed.buttons.push({ name:'下一曲' });
    expect(button(changed, 'next')).toBeUndefined();
    expect(target({ ...observation(), sensitive:true }, scene(), 'next')).toBeUndefined();
  });

  it('requires both matching favorite controls for the current visible title', () => {
    const start = scene(), heart = { name:'收藏《甲》', pressed:false };
    start.buttons.push(heart);
    expect(button(start, 'favorite')).toBeUndefined();
    start.buttons.push({ ...heart });
    expect(button(start, 'favorite')).toEqual(heart);
    expect(button(start, 'unfavorite')).toBeUndefined();
    expect(button({ ...start, list:sequence(1) }, 'favorite')).toBeUndefined();
    start.buttons.at(-1)!.pressed = true;
    expect(button(start, 'favorite')).toBeUndefined();
  });

  it('accepts a single current-track favorite only with a matching row receipt', () => {
    const heart = { name:'收藏当前曲目', pressed:false };
    const current = scene();
    current.buttons.push(heart);
    const page = observation();
    page.controls[0].name = heart.name;
    expect(target(page, current, 'favorite')).toBeUndefined();
    current.buttons[2].currentFavorite = true;
    expect(target(page, current, 'favorite')).toBe(9);
    expect(target(page, current, 'unfavorite')).toBeUndefined();
    page.controls.push({ ...page.controls[0], id:10 });
    expect(target(page, current, 'favorite')).toBeUndefined();
    page.controls.pop();
    current.list!.synced = false;
    expect(target(page, current, 'favorite')).toBeUndefined();
  });

  it('uses only translatable fixed, non-actionable receipts', () => {
    const items:Item[] = ['标签页','曲目','频道','音量','静音','搜索','筛选','收藏','主题','键盘'];
    for (const item of items) for (const pass of [true, false]) {
      const result = receipt(item, pass);
      expect(result.state).toBe(pass ? 'passed' : 'skipped');
      if (item !== '频道') expect(interactions915[result.name]).toBeTruthy();
      expect(interactions915[result.detail!]).toBeTruthy();
    }
  });
});
