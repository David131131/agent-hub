// After desktop:build, run desktop/node_modules/.bin/electron desktop/test/language.electron.mjs [screenshots].
import { app } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { once } from 'node:events';

const output = process.argv[2];
if (output) mkdirSync(output, { recursive:true });
const { data, projectsDir, agents } = isolatedDesktop({language:null});
const config = join(data, 'config.json');
writeFileSync(config, JSON.stringify({
  ...JSON.parse(readFileSync(config)), lead:'codex', reviewer:'codex', enabledAgents:['codex'],
}));
mkdirSync(join(projectsDir,'项目团队'), {recursive:true});
writeFileSync(join(projectsDir,'项目团队','notes.md'),'# 原始标题\n');
writeFileSync(agents.codex.bin, `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0' ;;
  login) echo 'Logged in with fixture' ;;
  *) exit 1 ;;
esac
`, {mode:0o755});
const prefs = () => JSON.parse(readFileSync(join(app.getPath('userData'),'desktop-settings.json')));
const timer = setTimeout(() => app.exit(1), 50000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  win.setContentSize(980,640);
  const run = js => win.webContents.executeJavaScript(js);
  async function until(expression) {
    for (let i=0; i<240; i++) {
      if (await run('Boolean('+expression+')')) return;
      await wait(25);
    }
    throw Error('Timed out: '+expression);
  }
  async function shot(name) {
    await wait(200);
    if (output) writeFileSync(join(output,name+'.png'), (await win.webContents.capturePage()).resize({width:980}).toPNG());
  }
  const settings = lang => `document.querySelector('button[aria-label="${lang==='en'?'Settings':'设置'}"]')`;
  const selector = `document.querySelector('[data-project-tools] select[aria-label="Language / 语言"]')`;
  async function choose(from, to) {
    await until(settings(from));
    await run(settings(from)+'.click()');
    await until(selector);
    assert.equal(await run(selector+'.value'),from);
    assert.ok(await run(selector+".closest('[data-project-tools]').getBoundingClientRect().left>=0"));
    await shot(from+'-settings');
    await run(`${selector}.value='${to}'; ${selector}.dispatchEvent(new Event('change',{bubbles:true}));`);
    await until(`document.documentElement.lang==='${to}' && ${settings(to)}`);
    assert.equal(prefs().language,to);
    if (await run(selector+'?.offsetWidth>0')) await run(settings(to)+'.click()');
  }
  win.webContents.once('did-finish-load',async () => {
    try {
      await until(`document.querySelector('header button[title*="Codex"]') && document.querySelector('textarea')`);
      assert.equal(await run('document.documentElement.lang'),'en');
      await shot('english');
      await run(`document.querySelector('button[title="Switch to dark mode"]').click()`);
      await until(`document.querySelector('button[title="Switch to light mode"]')`);
      await shot('english-dark');
      await run(`document.querySelector('button[title="Switch to light mode"]').click()`);
      assert.ok(await run(`document.body.innerText.includes('1 member') && !document.body.innerText.includes('1 members')`));
      await until(`document.querySelector('button[aria-label="Search all sessions"]')`);
      await run(`window.draftBox=[...document.querySelectorAll('textarea')].find(el=>el.offsetWidth);
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(window.draftBox, '请检查项目首页的布局，保留现有导航。');
        window.draftBox.dispatchEvent(new Event('input',{bubbles:true}));`);
      await run('document.querySelector(\'button[aria-label="Project files"]\').click()');
      await until('document.querySelector(\'[data-editor-path="notes.md"]\')');
      await run('document.querySelector(\'[data-editor-path="notes.md"]\').click()');
      await until('document.querySelector(".cm-content")?.textContent.includes("原始标题")');
      await run('document.querySelector(".cm-content").focus()');
      await win.webContents.insertText('Uno ');
      await until('document.querySelector(\'[data-editor-tab][title*="Unsaved"]\')');
      await until('document.querySelector(\'[aria-label="Find in file"]\')');
      await shot('english-editor');
      await choose('en','zh-CN');
      await until('document.querySelector(\'[data-editor-tab][title*="未保存"]\')');
      await until('document.querySelector(".cm-content")?.textContent.startsWith("Uno # 原始标题")');
      await until('document.querySelector(\'[aria-label="在文件中查找"]\')');
      await shot('chinese-editor');
      await run('document.querySelector(\'button[aria-label="收起编辑器"]\').click()');
      await until('!document.querySelector("[data-editor-workspace]")');
      await run('document.querySelector(\'button[aria-label="项目文件"]\').click()');
      await until('document.querySelector(".cm-content")?.textContent.startsWith("Uno # 原始标题")');
      await run('document.querySelector(".cm-content").dispatchEvent(new KeyboardEvent("keydown", {key:"z",metaKey:true,ctrlKey:false,bubbles:true,cancelable:true}))'.replace('metaKey:true,ctrlKey:false',process.platform==='darwin'?'metaKey:true':'ctrlKey:true'));
      await until('!document.querySelector(\'[data-editor-tab][title*="未保存"]\')');
      await run('document.querySelector(\'button[aria-label="收起编辑器"]\').click()');
      assert.equal(readFileSync(join(projectsDir,'项目团队','notes.md'),'utf8'),'# 原始标题\n');
      console.log('PASS editor language switch preserves unsaved text, undo and original file');
      await until(`document.querySelector('header button[title^=项目团队]')`);
      assert.equal(await run('window.draftBox.isConnected && window.draftBox.value'),'请检查项目首页的布局，保留现有导航。');
      await shot('chinese');
      await run(`document.querySelector('button[title="切换到深色模式"]').click()`);
      await until(`document.querySelector('button[title="切换到浅色模式"]')`);
      await shot('chinese-dark');
      await run(`document.querySelector('button[title="切换到浅色模式"]').click()`);
      await run(`document.querySelector('button[aria-label^="Agent 权限"]').click()`);
      await until(`document.body.innerText.includes('请求批准') && document.body.innerText.includes('自动批准')`);
      await shot('permissions-zh');
      const ready = once(win.webContents,'did-finish-load');
      win.webContents.reload();
      await ready;
      await until(`document.documentElement.lang==='zh-CN' && document.querySelector('header button[title^=项目团队]')`);
      await choose('zh-CN','en');
      await until(`document.querySelector('header button[title^="Project team"]')`);
      await until(`document.body.innerText.includes('项目团队')`);
      await run(`document.querySelector('button[aria-label^="Agent permissions"]').click()`);
      await until(`document.body.innerText.includes('Request approval') && document.body.innerText.includes('Auto-approve')`);
      await shot('permissions-en');
      await run(`document.querySelector('button[aria-label^="Agent permissions"]').click()`);
      await run(`document.querySelector('header button[title^="Project team"]').click()`);
      await until("document.querySelector('dialog[open]')");
      assert.ok(!await run("document.body.innerText.includes('新对话')"));
      await shot('team');
      await run("[...document.querySelectorAll('dialog[open] button')].find(b=>b.innerText.trim()==='Cancel').click()");
      await until("!document.querySelector('dialog[open]')");
      for (const [index,name] of ['projects','accounts','settings'].entries()) {
        await run(settings('en')+'.click()');
        await until(selector+'?.offsetWidth');
        await run("document.querySelectorAll('[data-project-tools] > button')["+index+"].click()");
        await shot(name);
        const copy = await run("document.body.innerText");
        const mixed=copy.split('\\n').filter(line=>/[一-龥]/.test(line) && !line.includes('项目团队') && !line.includes('简体中文')).slice(0,24);
        assert.deepEqual(mixed,[],name+' includes untranslated interface text: '+mixed.join(', '));
      }
      console.log('PASS English default, Chinese and English, settings persistence, permission labels, project names and draft continuity');
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error,await run('document.body.innerText.slice(0,800)').catch(()=>''));
      await shot('failure');
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
