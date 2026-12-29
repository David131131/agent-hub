import { describe, expect, it } from 'vitest';
import type { Check } from '../desktop/src/shared/types.js';
import { checkEvidence, guidanceIssue, resultText } from '../desktop/src/components/briefs/result.js';
import { setLanguage } from '../desktop/src/i18n/index.js';
import { english } from '../desktop/src/i18n/strings.js';
import { studioBeta } from '../desktop/src/i18n/studioBeta.js';

const check = (name:string, state:Check['state']='passed'):Check=>({name,state});
const files = check('文件完整性');
const site = check('静态入口与本地资源');
const layout = check('页面验收 · 布局');
const theme = check('页面验收 · 主题');
const search = check('页面验收 · 搜索');

describe('first-screen validation scope', () => {
  it('separates file, static HTML, layout and interaction receipts', () => {
    expect(checkEvidence([files],'passed').scope).toContain('文件完整性');
    expect(checkEvidence([files,site],'passed').scope).toContain('静态');
    expect(checkEvidence([files,site,layout],'passed').scope).toContain('布局');
    expect(checkEvidence([files,site,layout,theme,search],'passed').scope).toMatch(/主题.*搜索/);
  });
  it('keeps a focus-only check and a playback signal within their actual scope', () => {
    const tab = { ...check('页面验收 · 键盘'), detail:'Tab 将可见焦点移到下一个播放器控件，未核实其他快捷键。' };
    const keys = checkEvidence([tab, check('页面验收 · 播放')], 'passed');
    expect(keys.scope).toContain('仅 Tab 焦点');
    expect(keys.scope).toContain('播放暂停信号');
    expect(keys.scope).not.toContain('键盘');
  });
  it('does not count a skipped interaction or infer coverage from project command text', () => {
    const skipped = check('页面验收 · 搜索','skipped');
    const evidence = checkEvidence([files,site,layout,theme,skipped],'passed');
    expect(evidence.passed).toBe(false);
    expect(evidence.scope).toContain('主题');
    expect(evidence.scope).not.toContain('搜索');
    expect(checkEvidence([files,check('npm run check-page')],'passed').scope).toBeUndefined();
    expect(checkEvidence([],'passed').scope).toBeUndefined();
  });
  it('does not claim a passed interaction contradicted by a later failure', () => {
    const evidence = checkEvidence([site,theme,check(theme.name,'failed')],'passed');
    expect(evidence.failed).toBe(true);
    expect(evidence.scope).not.toContain('主题');
  });
  it('uses localized labels without changing the underlying inspection record', () => {
    const checks=[site,theme,search];
    const before=JSON.stringify(checks);
    const existing = {...english};
    try {
      Object.assign(english,studioBeta);
      setLanguage('en');
      expect(checkEvidence(checks,'passed').scope).toMatch(/Theme.*Search/);
    } finally {
      setLanguage('zh-CN');
      Object.assign(english,existing);
      for(const key of Object.keys(studioBeta)) if(!Object.hasOwn(existing,key)) delete (english as Record<string,string>)[key];
    }
    expect(JSON.stringify(checks)).toBe(before);
  });
});

describe('important instructions survive a short display', () => {
  const filler='Reading the implementation log.\n'.repeat(26);
  it.each(['Requires consent to publish.', 'Access denied by the owner.', 'Authorize access before running.', '先备份所有数据。', '此步骤会清除用户设置。'])(
    'preserves %s', warning=>{
      const original='## Result\nAdded a theme selector.\n## Progress\n'+filler+warning;
      expect(resultText(original,{restrictClaims:true})).toContain(warning);
    });
});

describe('inline additions', () => {
  const issue=(...states:('unknown'|'received'|'rejected'|'sending')[])=>guidanceIssue(
    states.map((status,at)=>({id:String(at), text:'...', at, status})));
  it('puts unknown delivery ahead of an earlier rejection and an outstanding confirmation',()=>{
    expect(issue('rejected','sending','unknown','received')?.status).toBe('unknown');
    expect(issue('rejected','received','sending')?.status).toBe('sending');
  });
  it('never presents a successful delivery as an outstanding issue',()=>{
    expect(issue('received','received')).toBeUndefined();
    expect(issue()).toBeUndefined();
  });
});
