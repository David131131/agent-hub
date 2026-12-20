// Run with Electron after desktop:build. No real CLI, login, paid request or public network.
import { app, dialog, nativeImage, nativeTheme } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const { projectsDir } = isolatedDesktop();
const dir = join(projectsDir, '行程清单');
mkdirSync(dir, { recursive: true });
const shots = process.argv[2] && resolve(process.argv[2]);
if (shots) mkdirSync(shots, { recursive: true });
writeFileSync(
  join(dir, 'index.html'),
  `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>出行清单</title><style>body{margin:0;font:16px system-ui;background:#f4f7f4;color:#162e28}
main{margin:7vh auto;max-width:620px;padding:24px}small{color:#4d695b;letter-spacing:3px}h1{font-size:36px}
button,input{font:inherit;color:inherit;padding:10px 18px;border-radius:10px;background:transparent;border:1px solid #90a99c}
button{background:#205546;color:white;cursor:pointer;margin:12px 0}input{max-width:70%}li{list-style:none;padding:18px 0;border-bottom:1px solid #aab8ae}
@media(prefers-color-scheme:dark){body{background:#142620;color:#e2eee9}small{color:#a5ccbc}}</style>
<main><small>TRAVEL / 01</small><h1>周末徒步清单</h1>
<input type="search" aria-label="搜索" placeholder="搜索装备">
<ul><li>☑ 防水背包</li><li>☑ 地图和指南针</li><li>☐ 饮用水</li></ul>
<button type="button" onclick="this.textContent='计数 '+(++count)">计数 0</button>
<script>let count=0</script></main></html>`,
);
writeFileSync(join(dir, 'private.html'), '<input type=password value="FICTITIOUS"/>');
writeFileSync(
  join(dir, 'broken.html'),
  '<h1>Broken</h1><img src="missing.png"><script>console.error("token=FICTITIOUS")</script>',
);
let approve = false;
dialog.showMessageBox = async (_w, opt) => {
  assert.match(opt.message, /当前预览里测试交互/);
  return { response: approve ? 1 : 0 };
};
const timer = setTimeout(() => {
  console.error('browser check test timed out');
  app.exit(1);
}, 80000);
app.once('browser-window-created', (_, win) => {
  const run = (expr) => win.webContents.executeJavaScript(expr);
  const until = async (expr) => {
    for (let n = 0; n < 230; n++) {
      if (await run('(async()=>Boolean(await (' + expr + ')))()')) return;
      await wait(60);
    }
    throw Error('Timed out: ' + expr);
  };
  const invoke = (method, ...args) => run('agentHub.' + method + '(...' + JSON.stringify(args) + ')');
  const open = async (name) => {
    const token = randomUUID();
    await invoke('openPage', {
      name,
      dir,
      token,
      interactive: true,
      bounds: { x: 12, y: 58, width: 690, height: 480 },
    });
    return { dir, token, devices: ['desktop', 'phone'], schemes: ['light', 'dark'], interact: true, vision: false };
  };
  const done = async (id) => {
    await until('agentHub.browserCheckStatus(' + JSON.stringify(id) + ').then(r=>!!r.endedAt)');
    const record = await invoke('browserCheckStatus', id);
    assert.ok(!JSON.stringify(record).includes('FICTITIOUS'));
    return record;
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("localStorage.getItem('agent-hub-last-project')===" + JSON.stringify(dir));
      await until("document.querySelector('nav[aria-label=主导航]')");
      win.setContentSize(1040, 700);
      win.show();
      const req = await open('index.html');
      await assert.rejects(invoke('startBrowserCheck', { ...req, url: 'https://invalid.test/' }));
      await assert.rejects(invoke('startBrowserCheck', { ...req, devices: ['phone', 'phone'] }));
      await assert.rejects(invoke('startBrowserCheck', { ...req, runId: '20260101-123456-abcd' }));
      const denied = await invoke('startBrowserCheck', req);
      assert.equal((await done(denied.id)).phase, 'stopped');
      console.log('PASS scoped IPC and native denial');
      approve = true;
      const first = await invoke('startBrowserCheck', req);
      const control = (command) => invoke('controlBrowserCheck', first.id, command);
      await until('agentHub.browserCheckStatus(' + JSON.stringify(first.id) + ").then(r=>r.phase==='running')");
      assert.equal((await control('pause')).phase, 'paused');
      assert.equal((await control('takeover')).phase, 'manual');
      await wait(240);
      assert.equal((await control('resume')).phase, 'running');
      const report = await done(first.id);
      console.log(
        'CHECK',
        report.phase,
        report.message,
        report.steps.filter((s) => s.kind === 'function' || s.state !== 'passed'),
      );
      assert.equal(report.steps.filter((s) => s.shot).length, 4);
      assert.ok(report.steps.some((s) => s.title === '计数按钮' && s.state === 'passed'));
      assert.ok(report.steps.some((s) => s.title === '搜索框输入' && s.state === 'passed'));
      assert.equal((await invoke('latestBrowserCheck', { dir })).id, first.id);
      const shot = report.steps.find((s) => s.shot).shot;
      assert.ok((await invoke('browserCheckShot', first.id, shot)).length > 800);
      await assert.rejects(invoke('browserCheckShot', denied.id, shot));
      await invoke('closePage', req.token);
      await assert.rejects(invoke('startBrowserCheck', req));
      console.log('PASS real view, takeover, resume, 4 viewports, input, click and scoped evidence');
      for (const name of ['private.html', 'broken.html']) {
        const target = await open(name);
        const started = await invoke('startBrowserCheck', {
          ...target,
          devices: ['phone'],
          schemes: ['dark'],
          interact: false,
          vision: true,
        });
        const check = await done(started.id);
        if (name === 'private.html') {
          assert.equal(check.steps.filter((s) => s.shot).length, 0);
          assert.ok(check.steps.some((s) => s.kind === 'model' && s.state === 'skipped'));
        } else {
          assert.equal(check.phase, 'failed');
          assert.ok(check.steps.some((s) => s.title === '图片加载' && s.state === 'failed'));
        }
        await invoke('closePage', target.token);
      }
      console.log('PASS sensitive page, failed image and redaction');
      const next = await open('index.html');
      const after = await invoke('startBrowserCheck', next);
      await invoke('closePage', next.token);
      assert.equal((await done(after.id)).phase, 'stopped');
      console.log('PASS detached view cancels check');
      await run(
        "window.btn=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===t);btn('预览').click()",
      );
      await until("btn('开启交互')");
      await run("btn('开启交互').click()");
      await until("btn('网页验收') && !btn('网页验收').disabled");
      await run("btn('网页验收').click()");
      await until("btn('开始验收')");
      await run("document.querySelector('[data-checks-panel] input[type=checkbox]').click();btn('开始验收').click()");
      await until("btn('再次验收')");
      await until("document.querySelector('[data-checks-panel]').innerText.includes('计数按钮')");
      if (shots)
        for (const theme of ['light', 'dark']) {
          nativeTheme.themeSource = theme;
          await run("document.documentElement.dataset.theme='" + theme + "'");
          await wait(350);
          // Electron captures native WebContentsView layers separately. Use the
          // actual native bounds, keeping both original captures for verification.
          const [child] = win.contentView.children;
          const outer = (await win.webContents.capturePage()).toPNG();
          const inner = (await child.webContents.capturePage()).toPNG();
          writeFileSync(join(shots, 'shell-' + theme + '.png'), outer);
          writeFileSync(join(shots, 'page-' + theme + '.png'), inner);
          const bg = nativeImage.createFromBuffer(outer),
            fg = nativeImage.createFromBuffer(inner);
          const { width, height } = bg.getSize(),
            { width: w, height: h } = fg.getSize();
          const scale = width / win.getContentBounds().width;
          const view = child.getBounds(),
            x = Math.round(view.x * scale),
            y = Math.round(view.y * scale);
          assert.ok(x + w <= width && y + h <= height && w > 0 && h > 0);
          const pixels = bg.toBitmap(),
            bitmap = fg.toBitmap();
          for (let j = 0; j < h; j++) bitmap.copy(pixels, 4 * ((j + y) * width + x), 4 * j * w, 4 * (j + 1) * w);
          writeFileSync(
            join(shots, 'integrated-' + theme + '.png'),
            nativeImage.createFromBitmap(pixels, { width, height }).toPNG(),
          );
        }
      await run("btn('反馈到草稿').click()");
      await until("btn('添加到对话')");
      await run("btn('添加到对话').click()");
      await until(
        "!document.querySelector('[data-checks-panel]') && document.querySelector('textarea')?.value.length>1",
      );
      console.log('PASS production UI and unsent feedback draft');
      clearTimeout(timer);
      app.quit();
    } catch (e) {
      console.error(e, await run('document.body.innerText.slice(-950)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
