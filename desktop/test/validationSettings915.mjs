// Test the bundled main process, preload and UI without a model, network or the user's profile.
import { app, dialog } from 'electron';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const { agents, data, projectsDir } = isolatedDesktop({ review: false });
mkdirSync(join(projectsDir, 'Practice'), { recursive: true });
const config = join(data, 'config.json');
const saved = () => JSON.parse(readFileSync(config, 'utf8'));
writeFileSync(config, JSON.stringify({
  ...saved(), enabledAgents: ['codex'], lead: 'codex', reviewer: 'codex',
}));
writeFileSync(join(data, 'metadata.cjs'), `
const fs = require('node:fs');
require('node:readline').createInterface({input: process.stdin}).on('line', text => {
  const req=JSON.parse(text);
  // Distinguish the sidebar subscription refresh from creation of a thread or a turn.
  if (!['initialize','initialized','account/rateLimits/read'].includes(req.method))
    fs.appendFileSync(process.env.AGENT_HUB_HOME+'/unexpected', String(req.method));
  if (req.id != null) console.log(JSON.stringify({id:req.id,result:{}}));
});
`);
writeFileSync(agents.codex.bin, `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0' ;;
  login) echo 'Logged in with fixture' ;;
  app-server) exec node "$AGENT_HUB_HOME/metadata.cjs" ;;
  *) echo "$1" >> "$AGENT_HUB_HOME/unexpected"; exit 1 ;;
esac
`, { mode: 0o755 });
dialog.showMessageBox = async () => ({ response: 0 });
const timer = setTimeout(() => app.exit(1), 70000);
app.once('browser-window-created', (_, win) => {
  const js = code => win.webContents.executeJavaScript(code);
  const find = text => '[...document.querySelectorAll("button")].find(b=>!b.disabled && b.offsetWidth && b.innerText.trim().startsWith(' + JSON.stringify(text) + '))';
  const until = async condition => {
    for (let attempt=0; attempt<240; attempt++) {
      if (await js(condition)) return;
      await wait(40);
    }
    throw new Error('Timeout ' + condition);
  };
  const click = async selector => {
    await until('!!' + selector);
    await js(selector + '.click()');
  };
  const live = 'document.querySelector("[data-live-page]")';
  const checked = 'document.querySelector("[data-validation-mode] input:checked")';
  const page = '[...document.querySelectorAll("select")].find(s=>s.querySelector("option[value=default]")&&s.querySelector("option[value=false]"))';
  async function open() {
    await until('!!document.querySelector("button[aria-label=新建会话]")');
    await click('document.querySelector("button[aria-label=设置]")');
    await click(find('路由与配置'));
    await until('!!' + checked);
    await js(`${checked}.closest("details").open=true`);
    await until(checked + '.closest("fieldset").offsetWidth > 0');
  }
  async function choose(mode, option) {
    await click('document.querySelector(\'[data-validation-mode] input[value="' + mode + '"]\')');
    await js(`(()=>{const select=${page};select.value='${option}';select.dispatchEvent(new Event("change",{bubbles:true}))})()`);
    assert.equal(await js(checked + '.value'), mode);
    assert.equal(await js(page + '.value'), option);
    await click(find('保存配置'));
    await until('document.body.innerText.includes("已保存到")');
  }
  win.webContents.once('did-finish-load', async () => {
    try {
      win.setSize(980, 640);
      win.showInactive();
      await open();
      assert.equal(await js(checked + '.value'), 'smart');
      assert.equal(await js(page + '.value'), 'default');
      assert.equal(await js(live+'.checked'),false);
      await click(live);
      assert.equal(await js(live+'.checked'),true);
      for (const [mode,option] of [['deep','true'], ['economy','true'], ['economy','false'], ['native','default']]) {
        await choose(mode, option);
        const {verification} = saved();
        assert.equal(verification.mode, mode);
        assert.equal(verification.browserChecks, {true:true,false:false}[option]);
        assert.equal(verification.enabled, true);
        assert.equal(verification.livePage,true);
        assert.equal(await js(live+'.disabled'), mode==='native'||mode==='economy'||option==='false');
        assert.equal(saved().agents.codex.bin, agents.codex.bin);
      }
      const loaded = new Promise(resolve => win.webContents.once('did-finish-load',resolve));
      win.webContents.reload();
      await loaded;
      await open();
      assert.equal(await js(checked + '.value'), 'native');
      assert.equal(await js(page + '.value'), 'default');
      await choose('smart','true');
      assert.equal(saved().verification.browserChecks,true);
      assert.equal(await js(live+'.checked'),true);
      assert.equal(await js(live+'.disabled'),false);
      await click(live);
      await choose('smart','true');
      assert.equal(saved().verification.livePage,false);
      assert(!existsSync(join(data, 'unexpected')), existsSync(join(data, 'unexpected')) ? readFileSync(join(data, 'unexpected'), 'utf8') : '');
      console.log('PASS settings bridge and reload preserved all four modes and page preferences, metadata only');
      clearTimeout(timer);
      app.quit();
    } catch (e) {
      console.error(e, await js('document.body.innerText.slice(0,640)').catch(()=> ''));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
