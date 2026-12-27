import { afterEach, expect, it } from 'vitest';
import { checkTitle, checkDetail } from '../desktop/src/i18n/checks914.js';
import { activityLabel } from '../desktop/src/components/workSessions/progress.js';
import { setLanguage } from '../desktop/src/i18n/index.js';

afterEach(()=>setLanguage('zh-CN'));
it('translates the local screen and sound checks without changing the persisted evidence',()=>{
  const layout={name:'页面验收 · 布局',detail:'横向溢出 · 390×844 深 16 像素、320×568 浅 2 像素'};
  const audio={name:'页面验收 · 播放',detail:'页面已静音。播放时检测到音频信号，暂停后信号消失，未验证听感。'};
  const progress='页面验收 · 视口 3/7 · 浅色与深色';
  setLanguage('en');
  expect(checkTitle(layout.name)).toBe('Page · Layout');
  expect(checkTitle('随附图片原件')).toBe('Original attached image');
  expect(checkDetail(layout)).toBe('Horizontal overflow · 390×844 dark 16 px, 320×568 light 2 px');
  expect(checkDetail(audio)).toContain('Sound quality was not assessed');
  expect(activityLabel(progress)).toContain('3/7 in light and dark');
  expect(checkDetail({name:'静态入口与本地资源',detail:'页面 1 个 · 经典脚本语法 2 段 · 复用解析 1 项 · 仅静态检查，未验证画面与交互'})).toBe(
    'Pages · 1 · Classic scripts · 2 · Reused parses · 1 · Static checks only. Visuals and interactions were not tested here.');
  setLanguage('zh-CN');
  expect(activityLabel(progress)).toBe(progress);
  expect(checkTitle(layout.name)).toBe(layout.name);
  expect(checkDetail(layout)).toBe(layout.detail);
  expect(checkDetail(audio)).toBe(audio.detail);
});
it('leaves project commands, diagnostic logs and member-provided content intact',()=>{
  setLanguage('en');
  expect(checkDetail({name:'npm run test',detail:'文件完整性'})).toBe('文件完整性');
  expect(checkDetail({name:'页面验收 · 布局',detail:'横向溢出 · 附加文字'})).toBe('横向溢出 · 附加文字');
  expect(checkTitle('自定义')).toBe('自定义');
});
