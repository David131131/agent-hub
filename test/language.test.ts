import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopStore } from '../desktop/electron/desktopStore.js';
import { language, languageOf, setLanguage, subscribeLanguage, tr } from '../desktop/src/i18n/index.js';
import { phaseLabelFor } from '../desktop/src/i18n/phase.js';
import { english } from '../desktop/src/i18n/strings.js';
import { conversationTitle } from '../desktop/src/shared/conversations.js';

const source = language();
const temp: string[] = [];
afterEach(() => {
  setLanguage(source);
  for (const dir of temp.splice(0)) rmSync(dir, { recursive:true, force:true });
});

describe('Desktop language', () => {
  it('uses English for new, legacy and unrecognized preferences without reactivating legacy consent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-language-'));
    temp.push(dir);
    expect(new DesktopStore(dir).language).toBe('en');
    writeFileSync(join(dir,'desktop-settings.json'), JSON.stringify({claudeQuotaConsent:true}));
    const store = new DesktopStore(dir);
    expect(store.language).toBe('en');
    expect(store.claude).toBe(false);
    store.setChannel('beta');
    store.setLanguage('zh-CN');
    const window = { bounds:{x:10,y:30,width:1300,height:800}, maximized:false, fullscreen:true };
    store.remember(window);
    expect(new DesktopStore(dir)).toMatchObject({language:'zh-CN',placement:window,claude:false,channel:'beta'});
    store.setChannel('stable');
    expect(new DesktopStore(dir).language).toBe('zh-CN');
    store.setLanguage('en');
    expect(new DesktopStore(dir)).toMatchObject({language:'en',placement:window,claude:false});
    for (const invalid of [null, false, {}, 'de', 'zh_CN']) expect(languageOf(invalid)).toBe('en');
  });

  it('changes only app labels and leaves user-supplied values and titles untouched', () => {
    setLanguage('zh-CN');
    let updates = 0;
    const unsubscribe = subscribeLanguage(() => updates++);
    expect(tr('请求批准')).toBe('请求批准');
    setLanguage('en');
    setLanguage('en');
    expect(tr('请求批准')).toBe('Request approval');
    expect(tr('自动批准')).toBe('Auto-approve');
    expect(tr('在{0}中打开','设置 $& {0}')).toBe('Open in 设置 $& {0}');
    expect(tr('toString')).toBe('toString');
    expect(phaseLabelFor('执行第 2/3 批任务')).toBe('Running batch 2 of 3');
    expect(conversationTitle({messages:[]})).toBe('New chat');
    expect(conversationTitle({messages:[], conversationTitle:'新对话'})).toBe('新对话');
    unsubscribe();
    setLanguage('zh-CN');
    expect(updates).toBe(1);
    expect(conversationTitle({messages:[]})).toBe('新对话');
  });

  it('keeps every interpolation and has an English entry for each literal UI message', () => {
    const issues:string[] = [];
    const tokens = (s:string) => s.match(/\{\d+\}/g)?.sort().join(',') ?? '';
    for (const [key, value] of Object.entries(english)) {
      if (!value.trim() || tokens(key)!==tokens(value) || /[▁�]/.test(value)) issues.push(key);
    }
    for (const root of ['desktop/src','desktop/electron']) {
      for (const file of readdirSync(root,{recursive:true,encoding:'utf8'})) {
        if (!/\.tsx?$/.test(file)) continue;
        const content = readFileSync(join(root,file),'utf8');
        for (const [, literal] of content.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
          const key = JSON.parse(literal);
          if (!Object.hasOwn(english,key)) issues.push(file+' '+literal);
        }
      }
    }
    expect(issues).toEqual([]);
  });
});
