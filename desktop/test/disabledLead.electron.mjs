// From repository root after desktop:build, run desktop/node_modules/.bin/electron desktop/test/disabledLead.electron.mjs
// Use the real desktop renderer, save/detect IPC and an offline, isolated Codex fixture.
import { app, ipcMain } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { data, projectsDir, agents } = isolatedDesktop();
const configFile = join(data, 'config.json');
const controls = join(data, 'desktop-connections.json');
const disabled = JSON.stringify({version:1,disabled:['claude']});
writeFileSync(controls, disabled);
writeFileSync(configFile, JSON.stringify({
  ...JSON.parse(readFileSync(configFile)), lead: 'claude', reviewer:'codex',
  enabledAgents:['claude','codex'],
}));
mkdirSync(join(projectsDir,'offline-project'), {recursive:true});
writeFileSync(agents.codex.bin, `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0' ;;
  login) echo 'Logged in with fixture' ;;
  *) exit 1 ;;
esac
`, {mode:0o755});
const saved = [];
let releaseProbe, refresh;
const probeGate = new Promise(resolve => { releaseProbe = resolve; });
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (name, listener) => handle(name, (...args) => {
  if (name === 'hub:saveTeam') saved.push(args[2].lead);
  if (name === 'hub:detectAgents' && saved.length) {
    refresh = probeGate.then(() => listener(...args));
    return refresh;
  }
  return listener(...args);
});
const timer = setTimeout(() => app.exit(1),45000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const run = js => win.webContents.executeJavaScript(js);
  async function until(expression) {
    for (let i=0; i<300; i++) {
      if (await run('Boolean('+expression+')')) return;
      await wait(25);
    }
    throw Error('Timed out: '+expression);
  }
  win.webContents.once('did-finish-load',async () => {
    try {
      await run(`window.buttonByText = name => [...document.querySelectorAll('button')].find(b => b.innerText.trim()===name);
        window.teamDialog = () => document.querySelector('dialog[aria-label=项目团队][open]');
        window.quick = () => teamDialog()?.querySelector('[aria-label="已连接的负责人"] button'); void 0;`);
      await until("buttonByText('更换负责人')");
      assert.equal(await run("!!buttonByText('打开连接向导')"), true);
      await run("buttonByText('更换负责人').click()");
      await until("quick()?.innerText.trim()==='Codex'");
      const claude = "teamDialog().querySelector('button[title=\"Claude Code\"]')";
      assert.equal(await run(claude + ".innerText.includes('账号已关闭')"),true);
      assert.equal(await run(claude + ".innerText.includes('未安装')"),false);
      await run('quick().click()');
      await until("quick()?.getAttribute('aria-pressed')==='true'");
      assert.deepEqual(saved,[]);
      await run("buttonByText('取消').click()");
      await until("!teamDialog() && buttonByText('更换负责人')");
      assert.deepEqual(saved,[]);
      await run("buttonByText('更换负责人').click()");
      await until("quick()?.getAttribute('aria-pressed')==='false'");
      await run('quick().click()');
      await until("quick()?.getAttribute('aria-pressed')==='true'");
      await run("buttonByText('保存团队').click()");
      // The quick pick already verified Codex. The header should update without waiting for a second probe.
      const switched = `!teamDialog() && document.querySelector('header button[title^=项目团队]')?.title.includes('Codex')
        && document.querySelector('header [aria-label=主线成员设置]')?.innerText.includes('Codex') && !buttonByText('更换负责人')`;
      await until(switched);
      assert.ok(refresh, 'the team refresh should run in the background');
      assert.equal(await run("document.body.innerText.includes('暂未就绪')"), false);
      releaseProbe();
      await refresh;
      await until(switched + " && !document.body.innerText.includes('正在核对 Codex 的连接')");
      assert.deepEqual(saved,['codex']);
      assert.equal(readFileSync(controls,'utf8'),disabled);
      assert.equal(JSON.parse(readFileSync(configFile)).lead,'claude');
      console.log('PASS paused lead, quick pick, discard, project-only save, no global credential or account changes');
      await wait(150);
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,550)').catch(()=>''));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
