// After desktop:build, run with Electron on a machine with python3.
// Real desktop, IPC and Python child. The only stub is the native trust prompt.
import { app, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
const { projectsDir } = isolatedDesktop();
const dir = join(projectsDir, '周报');
const shots = process.argv[2] && resolve(process.argv[2]);
if (shots) mkdirSync(shots, { recursive: true });
mkdirSync(dir, { recursive: true });
const mark = join(dir, 'started.txt');
writeFileSync(
  join(dir, 'main.py'),
  [
    'from pathlib import Path',
    'import time',
    'Path("started.txt").write_text("ok")',
    'print("READY-LOCAL", flush=True)',
    'print("password=FICTITIOUS", flush=True)',
    'time.sleep(25)',
  ].join('\n'),
);
writeFileSync(
  join(dir, '本周进展.md'),
  '# 产品周报\n\n本周完成了首页改版，并收集了 18 条试用反馈。\n\n## 下周安排\n\n- 整理试用反馈，确定优先级\n- 完成移动端布局测试\n- 更新使用说明',
);
writeFileSync(join(dir, '访问记录.csv'), '星期,访问量,注册量\n周一,142,19\n周二,167,23\n周三,258,34');
writeFileSync(join(dir, '.env'), 'DUMMY=TEST');
let prompts = 0;
dialog.showMessageBox = async (_w, options) => {
  assert.match(options.message, /试运行 Python/);
  assert.ok(options.detail.includes(dir) && options.detail.includes('main.py'));
  return { response: ++prompts === 1 ? 0 : 1 };
};
const timeout = setTimeout(() => {
  console.error('runtime timeout');
  app.exit(1);
}, 55000);
app.once('browser-window-created', (_, win) => {
  const run = (code) => win.webContents.executeJavaScript(code);
  async function until(expr) {
    for (let i = 0; i < 180; i++) {
      if (await run('Boolean(' + expr + ')')) return;
      await wait(80);
    }
    throw Error('Timed out: ' + expr);
  }
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("localStorage.getItem('agent-hub-last-project')===" + JSON.stringify(dir));
      await until("document.querySelector('nav[aria-label=主导航]')");
      win.setContentSize(1080, 720);
      win.showInactive();
      await run(
        "window.btn=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===t);[...document.querySelectorAll('nav button')].find(b=>b.innerText.startsWith('成果')).click()",
      );
      await until('document.querySelector(\'[data-file="本周进展.md"]\')');
      assert.equal(await run('!!document.querySelector(\'[data-file=".env"]\')'), false);
      await run('document.querySelector(\'[data-file="本周进展.md"]\').click()');
      await until("document.body.innerText.includes('移动端布局测试')");
      if (shots)
        for (const mode of ['light', 'dark']) {
          await run("document.documentElement.dataset.theme='" + mode + "'");
          await wait(360);
          writeFileSync(join(shots, 'integrated-' + mode + '.png'), (await win.webContents.capturePage()).toPNG());
        }
      await run("btn('运行项目').click()");
      await until("btn('启动运行') && !btn('启动运行').disabled");
      assert.equal(existsSync(mark), false);
      await run("btn('启动运行').click()");
      await until("document.body.innerText.includes('已取消启动')");
      assert.equal(existsSync(mark), false);
      await run("btn('启动运行').click()");
      await until("document.body.innerText.includes('READY-LOCAL') && btn('停止运行')");
      assert.equal(prompts, 2);
      assert.equal(existsSync(mark), true);
      assert.equal(await run("document.body.innerText.includes('FICTITIOUS')"), false);
      win.hide();
      win.showInactive();
      await until("btn('启动运行') && document.body.innerText.includes('已停止')");
      console.log('PASS production center, real Python, denied then approved, redacted logs and hidden window stop');
      clearTimeout(timeout);
      app.quit();
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,1050)').catch(() => null));
      app.quit();
      process.exitCode = 1;
    }
  });
});
await import('../dist-electron/main.mjs');
