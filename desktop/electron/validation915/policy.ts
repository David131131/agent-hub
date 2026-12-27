import type { Check } from '../../../src/core/verification.js';
import type { Observation } from '../checks/contract.js';
import type { Scene, List } from './dom.js';

const passed = {
  标签页: '切换标签后选中项和可见内容同步变化，已恢复原标签和内容。',
  曲目: '切到下一首再返回，播放器曲名与列表选中项同步。',
  频道: '切到下一频道再返回，选中项与频道显示同步。',
  音量: '页面音量调至零后信号消失，恢复原值后信号重现。',
  静音: '页面静音后信号消失，取消静音后信号重现。',
  搜索: '搜索只显示匹配项，清空后恢复原列表。',
  筛选: '只看收藏时仅显示临时收藏的曲目，关闭后恢复原列表。',
  收藏: '临时添加与取消收藏后分别刷新，选中状态均保留。',
  主题: '切换后正文前景与背景明暗反转，已切回原主题。',
  键盘: '上下方向键调节了页面音量，已恢复原值。',
} as const;

export type Item = keyof typeof passed;
export function receipt(item: Item, success: boolean): Check {
  return {
    name: '页面验收 · ' + item,
    state: success ? 'passed' : 'skipped',
    detail: success ? passed[item] : '未能安全核实操作结果与还原。',
  };
}

export const controls = {
  next: /^(?:下一首|下一曲|下一频道|next (?:song|track|channel|station))$/i,
  previous: /^(?:上一首|上一曲|上一频道|previous (?:song|track|channel|station))$/i,
  mute: /^(?:静音|mute)$/i,
  unmute: /^(?:取消静音|恢复音量|unmute)$/i,
  clear: /^(?:清空搜索|清除搜索|clear search)$/i,
  filter: /^(?:只看收藏|仅看收藏|仅显示收藏|favorites only)$/i,
  light: /^(?:切换(?:到|至)浅色(?:主题|模式)|switch to light (?:theme|mode))$/i,
  dark: /^(?:切换(?:到|至)深色(?:主题|模式)|switch to dark (?:theme|mode))$/i,
};
export type Action = keyof typeof controls | 'favorite' | 'unfavorite';

export function button(scene: Scene, action: Action) {
  if (action === 'favorite' || action === 'unfavorite') {
    const list = scene.list;
    if (list?.kind !== '曲目' || !list.synced || list.names.length !== list.visible.length) return;
    const liked = action === 'unfavorite';
    const label = (liked ? '取消收藏' : '收藏') + '《' + list.names[list.selected] + '》';
    const matches = scene.buttons.filter(b => b.name === label);
    const mirrored = scene.buttons.filter(b => b.name === '收藏当前曲目');
    if (!matches.length && mirrored.length === 1 && mirrored[0].currentFavorite && mirrored[0].pressed === liked)
      return mirrored[0];
    if (!matches.length && !mirrored.length) {
      const name = (liked ? '取消收藏' : '收藏') + list.names[list.selected];
      const pair = scene.buttons.filter(b => b.name === name);
      if (pair.length === 2 && pair.every(b => b.pairedFavorite && b.pressed === liked)) return pair[0];
    }
    if (matches.length === 2 && matches.every(b => b.pressed === liked)) return matches[0];
    return;
  }
  const matches = scene.buttons.filter(b => controls[action].test(b.name));
  if (matches.length === 1) return matches[0];
}

export function target(page: Observation, scene: Scene, action: Action) {
  if (page.sensitive || page.controls.some(c => c.sensitive !== false)) return;
  const b = button(scene, action);
  if (!b) return;
  const matches = page.controls.filter(c => c.name === b.name);
  const pair = (action === 'favorite' || action === 'unfavorite') && !b.currentFavorite;
  if (matches.length !== (pair ? 2 : 1)) return;
  if (matches.every(c => c.role === 'button' && c.type === 'button' && !c.disabled && !c.href)) return matches[0].id;
}

export function sameList(a: List, b?: List) {
  return !!b && a.kind === b.kind && a.names.length === b.names.length && a.names.every((name, i) => name === b.names[i]);
}

export function original(a: List, b?: List) {
  return !!b && sameList(a, b) && b.synced && b.selected === a.selected && b.frequency === a.frequency &&
    b.drawing === a.drawing && a.names.length === b.visible.length && a.names.every((name, i) => name === b.visible[i]);
}

export function advanced(a: List, b?: List) {
  return !!b && sameList(a, b) && a.synced && b.synced && b.visible.length === a.names.length &&
    b.selected === (a.selected + 1) % a.names.length &&
    (a.drawing === undefined ? b.drawing === undefined : b.drawing !== undefined && a.drawing !== b.drawing) &&
    (a.frequency === undefined ? b.frequency === undefined : b.frequency !== undefined && a.frequency !== b.frequency);
}
