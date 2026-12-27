import { allViews, layoutHint } from '../../../src/core/verification914/viewport.js';
import { language, tr } from './index.js';
import { interactions915 } from './interactions915.js';
import { delivery914 } from './delivery914.js';

// Translate only known host receipts, never arbitrary commands, member output
// or free-form logs. Keep the source text in storage and in repair evidence.
const checks = new Set(['文件完整性','功能验收','自动验收','新图原件','随附图片原件','静态入口与本地资源',
  ...Object.keys(interactions915).filter(title=>title.startsWith('页面验收 · ')),
  '页面验收 · 布局','页面验收 · 资源','页面验收 · 频道','页面验收 · 播放','页面验收 · 控制台']);

export function checkTitle(name:string) {
  return checks.has(name) ? tr(name) : name;
}

export function checkDetail(check:{name:string;detail?:string}) {
  const {name,detail}=check;
  if (!detail || language()!=='en' || !checks.has(name)) return detail;
  if (Object.hasOwn(delivery914,detail) || Object.hasOwn(interactions915,detail)) return tr(detail);
  if (name==='文件完整性') {
    const m=/^检查改动清单 · (\d+) 个文件(?: · 同路径同内容复用 (\d+) 项)?$/.exec(detail);
    if (m) return 'Changed files checked · '+m[1]+(m[2]?' · Reused for identical files at the same path · '+m[2]:'');
  }
  if (name==='静态入口与本地资源') {
    if (detail.includes('HTML 重复 ID · ')) return detail.split('\n').map(line =>
      line.replace(/ HTML 重复 ID · (\d+) \/ (\d+)$/, ' · Duplicate HTML ID on lines $1 and $2')
        .replace(/^仅静态检查，未验证画面与交互$/, 'Static checks only. Visuals and interactions were not tested here.')
    ).join('\n');
    const m=/^页面 (\d+) 个 · 经典脚本语法 (\d+) 段(?: · 复用解析 (\d+) 项)?( · [^\n]+)$/.exec(detail);
    if (m) {
      const parts=m[4].slice(3).split(' · ');
      const scope=parts.map(item=>{
        if (item==='仅静态检查，未验证画面与交互') return 'Static checks only. Visuals and interactions were not tested here.';
        if (item==='部分文件受限或超出检查范围') return 'Some files were restricted or out of scope.';
        return item.replace(/^外链 (\d+) 个未访问$/,'External links not opened · $1')
          .replace(/^模块脚本 (\d+) 段未解析$/,'Module scripts not parsed · $1')
          .replace(/^动态引用 (\d+) 个未核对$/,'Dynamic references not checked · $1');
      });
      return ['Pages · '+m[1],'Classic scripts · '+m[2],...(m[3]?['Reused parses · '+m[3]]:[]),...scope].join(' · ');
    }
  }
  const hint=layoutHint(name,detail);
  if (hint) return tr(hint.reason)+' · '+hint.views.map(v=>v===allViews?'7 viewports, light and dark':
    v.replace(' 深',' dark').replace(' 浅',' light')).join(', ');
  if (name==='页面验收 · 布局' || name==='页面验收 · 资源') {
    if (/^(横向溢出|图片加载失败) · [0-9× 浅深像素、]+$/.test(detail))
      return detail.replace('横向溢出','Horizontal overflow').replace('图片加载失败','Image failed to load')
        .replaceAll(' 深',' dark').replaceAll(' 浅',' light').replaceAll(' 像素',' px').replaceAll('、',', ');
    if (/^(7 种视口、浅深两色|仅核对 \d+\/14 组视口与主题)( · |$)/.test(detail))
      return detail.replace('7 种视口、浅深两色','7 viewports, light and dark')
        .replace(/^仅核对 (\d+)\/14 组视口与主题/,'Only $1/14 viewport and theme combinations checked')
        .replace('部分页面未检测到可见内容','No visible content detected in some views')
        .replace('仅抽查横向尺寸','Horizontal sizing only')
        .replace('请目测裁切、遮挡与对比度','Check clipping, overlap and contrast visually')
        .replace('视觉效果需人工核对','Review the appearance manually');
    if (detail==='图片加载失败 · 7 种视口、浅深两色') return 'Image failed to load across 7 viewports in both themes';
  }
  return detail;
}
