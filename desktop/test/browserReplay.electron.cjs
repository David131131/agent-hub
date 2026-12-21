// Real BrowserCenter + runner + React via a fixture preload. Page, consent and vision provider are simulated.
// npm run desktop:build && desktop/node_modules/.bin/electron desktop/test/browserReplay.electron.cjs
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const tmp = fs.mkdtempSync(path.join(tmpdir(), 'hub-web-replay-'));
const key = '/demo';
const project = path.join(tmp, 'site');
const other = path.join(tmp, 'other');
fs.mkdirSync(project);
fs.mkdirSync(other);
app.setPath('userData', tmp);
app.dock?.hide();
const timeout = setTimeout(() => {
  console.error('web replay timed out');
  app.exit(1);
}, 50000);
app.once('quit', () => {
  clearTimeout(timeout);
  fs.rmSync(tmp, { force: true, recursive: true });
});
app
  .whenReady()
  .then(async () => {
    const assets = path.join(__dirname, '../dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((n) => n.endsWith('.css')),
      ),
      path.join(tmp, 'theme.css'),
    );
    buildSync({
      entryPoints: [path.join(__dirname, 'browserReplay.fixture.jsx')],
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      outfile: path.join(tmp, 'app.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const entry = path.join(tmp, 'center.cjs');
    buildSync({
      entryPoints: [path.join(__dirname, '../electron/checks/center.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      outfile: entry,
    });
    const { BrowserCenter } = require(entry);
    const preload = path.join(tmp, 'preload.cjs');
    fs.writeFileSync(
      preload,
      'const {contextBridge,ipcRenderer}=require("electron");const api={};for (const name of ["browserReplay","startBrowserCheck","browserCheckStatus","controlBrowserCheck"]) api[name]=(...args)=>ipcRenderer.invoke(name,...args); contextBridge.exposeInMainWorld("checks",api);',
    );
    const head = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').split('<body>')[0];
    fs.writeFileSync(
      path.join(tmp, 'index.html'),
      head +
        '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>',
    );
    const win = new BrowserWindow({
      width: 980,
      height: 640,
      frame: false,
      show: false,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        preload,
        backgroundThrottling: false,
      },
    });
    const run = (code) => win.webContents.executeJavaScript(code);
    const requests = [];
    const prompts = [];
    const caps = [];
    let analyzed = 0;
    let active = { dir: key, token: 'before' };
    const page = {
      source: (token) => (token === active.token ? active : null),
      probe: (token) => {
        let count = 0;
        return {
          signal: new AbortController().signal,
          viewport: async () => {},
          observe: async () => ({
            width: 390,
            height: 844,
            scrollWidth: 390,
            scrollHeight: 844,
            media: 1,
            covered: 0,
            clipped: 0,
            brokenImages: 0,
            lowContrast: 0,
            sensitive: false,
            title: 'private',
            text: 'private',
            controls: [{ id: 1, role: 'button', name: '计数 ' + count, type: 'button' }],
          }),
          perform: async () => {
            if (token === 'after') count++;
          },
          issues: () => [{ kind: 'console', detail: 'private log' }].filter(() => token === 'before'),
          capture: async (full) => {
            caps.push([token, !!full]);
            return new Uint8Array([1, 2, 3]);
          },
          dispose: async () => {},
        };
      },
    };
    const sessions = {
      previewRoot: (dir) => (dir === key ? project : other),
      inspectScreenshot: async () => {
        analyzed++;
        return '["clear"]';
      },
    };
    dialog.showMessageBox = async (_win, opt) => {
      prompts.push(opt.message);
      return { response: 1 };
    };
    const center = new BrowserCenter(sessions, page, () => win);
    ipcMain.handle('startBrowserCheck', (_e, request) => {
      requests.push(request);
      return center.start(request);
    });
    ipcMain.handle('browserCheckStatus', (_e, id) => center.status(id));
    ipcMain.handle('controlBrowserCheck', (_e, id, command) => center.control(id, command));
    ipcMain.handle('browserReplay', (_e, dir, change) => center.replay(dir, change));
    async function check(code) {
      for (let i = 0; i < 120; i++) {
        if (await run('Boolean(' + code + ')')) return;
        await delay(50);
      }
      throw Error(code + '\n' + (await run('document.body.innerText.slice(0,850)')));
    }
    async function click(name) {
      const b = 'btn(' + JSON.stringify(name) + ')';
      await check(b + ' && !' + b + '.matches(":disabled")');
      await run(b + '.click()');
      await delay(30);
    }
    await win.loadFile(path.join(tmp, 'index.html'));
    win.showInactive();
    await check('window.btn && btn("手机")');
    await click('手机');
    await click('深色');
    await run(
      'typeGoal("检查计数按钮");box("交互测试").click();box("模型视觉分析").click();access("select").value="full";access("select").dispatchEvent(new Event("change",{bubbles:true}));true',
    );
    await click('开始验收');
    await check('btn("保存复验设置")');
    const original = center.latest({ dir: key });
    assert.equal(original.phase, 'failed');
    assert.equal(center.replay(key), undefined);
    assert.throws(() => center.replay('/other', { save: original.id }));
    await click('保存复验设置');
    await check('document.body.innerText.includes("已保存，可在本项目新版")');
    const first = center.replay(key);
    assert(first.id !== original.id && first.testedInteraction);
    assert(!/private|shot|fullPage|vision|before|detail/.test(JSON.stringify(first)));
    assert.throws(() => center.replay(key, { clear: original.id }));
    await click('起草修复请求');
    await check('drafts.length===0');
    await click('添加到对话');
    await check('drafts.length===1 && !drafts[0].attachment');
    console.log('PASS failed manual check, explicit save, minimal snapshot and user-initiated repair draft');
    active = { dir: key, runId: '20261221-112233-adc1', token: 'after' };
    await run('change(' + JSON.stringify(active) + ')');
    await click('载入复验设置');
    await check(
      'access("textarea").value==="检查计数按钮" && access("textarea").matches(":disabled") && btn("开始复验").disabled',
    );
    await check('!box("模型视觉分析").checked && !box("交互测试").checked && access("select").value==="visible"');
    assert.equal(requests.length, 1);
    await run('box("交互测试").click()');
    await click('开始复验');
    await check('document.body.innerText.includes("本次缺项") && document.body.innerText.includes("失败 → 通过")');
    await check('document.body.innerText.includes("未完整验证")');
    assert.equal(requests.length, 2);
    assert.equal(prompts.length, 2);
    assert.equal(analyzed, 1);
    assert.deepEqual(requests[1], {
      ...active,
      devices: first.devices,
      schemes: first.schemes,
      goal: first.goal,
      interact: true,
      vision: false,
    });
    assert(caps.some(([k, full]) => k === 'before' && full));
    assert(!caps.some(([k, full]) => k === 'after' && full));
    assert.equal(center.latest(active).phase, 'passed');
    assert.throws(() => center.replay(key, { save: center.latest(active).id }));
    await click('再次验收');
    await click('清除');
    await check('!btn("载入复验设置")');
    assert.equal(center.replay(key), undefined);
    console.log(
      'PASS fresh project version, original goal and devices, reapproval, missing analysis, no automatic dispatch',
    );
    center.replay(key, { save: original.id });
    fs.renameSync(project, project + '-old');
    fs.mkdirSync(project);
    assert.equal(center.replay(key), undefined);
    assert.throws(() => center.replay(key, { save: original.id }));
    active = { dir: key, token: 'before' };
    const attempt = center.start({ ...requests[0], goal: '密码 abc123456', interact: false, vision: false });
    await check('!btn("载入复验设置")');
    for (let i = 0; i < 80 && !attempt.endedAt; i++) await delay(20);
    assert.equal(attempt.phase, 'failed');
    assert.throws(() => center.replay(key, { save: attempt.id }), /敏感/);
    center.forget();
    console.log('PASS replacement directory and refusal to retain credentials');
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
