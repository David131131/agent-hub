// After desktop:build, run desktop/node_modules/.bin/electron desktop/test/projectInteractions.electron.cjs [--benchmark]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-projects-'));
app.setPath('userData', tmp);
app.dock?.hide();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.on('quit', () => fs.rmSync(tmp, {recursive: true, force: true, maxRetries: 3}));
const timer = setTimeout(() => app.exit(1), 60000);
app.whenReady().then(async () => {
  const assets = path.resolve(__dirname, '../dist/assets');
  fs.copyFileSync(path.join(assets, fs.readdirSync(assets).find(n => n.endsWith('.css'))), path.join(tmp,'theme.css'));
  await require('esbuild').build({
    entryPoints: [path.join(__dirname,'projectInteractions.fixture.jsx')], bundle: true, jsx: 'automatic',
    format: 'esm', outfile: path.join(tmp,'app.js'), define: {'process.env.NODE_ENV':'"production"'},
  });
  fs.writeFileSync(path.join(tmp, 'index.html'),
    '<!DOCTYPE html><meta charset="UTF-8"><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script>');
  const win = new BrowserWindow({ width: 980, height: 640, frame: false, show: false,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  await win.loadFile(path.join(tmp,'index.html'));
  const run = js => win.webContents.executeJavaScript(js);
  const expect = async js => {
    for (let i=0; i<100; i++) {
      if (await run('Boolean(' + js + ')')) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Unmet condition: ' + js + ' ' + errors.join('; '));
  };
  if (process.argv.includes('--benchmark') || process.argv.includes('--benchmark-only')) {
    for (const total of [12, 500, 2500]) console.log(JSON.stringify(await run('measure('+total+')')));
  }
  if (!process.argv.includes('--benchmark-only')) {
    await run(`window.btn = name => [...document.querySelectorAll('button')].find(b => b.ariaLabel===name || b.innerText===name);
      window.rows = () => document.querySelectorAll('[aria-label="运行记录列表"] > button');
      window.has = text => document.body.innerText.includes(text);
      mount(2500)`);
    await expect("rows().length===40 && btn('上一页运行记录').disabled && has('1–40 / 2500')");
    await run("btn('下一页运行记录').click()");
    await expect("rows()[0].innerText.includes('记录 #40') && has('41–80 / 2500')");
    await run("btn('当前项目').click()");
    await expect("has('1–40 / 1249') && !has('原目录的历史记录') && has('result.json 无法读取')");
    await run("btn('全部项目').click()");
    await expect("has('原目录的历史记录') && has('1–40 / 2500')");
    await run("mount(41);btn('下一页运行记录').click()");
    await expect("rows().length===1 && has('41–41 / 41') && btn('下一页运行记录').disabled");
    await run("mount(12,'/sample/beta')");
    await expect("rows().length===12 && !btn('下一页运行记录') && has('正在打开 beta') && document.querySelector('button[aria-label^=打开「]').disabled");
    await run("mount(12);btn('刷新').click();document.querySelector('[title=刷新列表]').click()");
    await expect("has('刷新中') && refreshCount()===1");
    await run("refresh.reject(Error('offline'))");
    await expect("has('刷新失败') && rows().length===12");
    await run("btn('刷新').click()");
    await expect("refreshCount()===2");
    await run("refresh.resolve()");
    await expect("has('已刷新') && !has('刷新失败')");
    await run("rows()[0].click()");
    await expect("btn('取消读取')");
    await run("btn('取消读取').click()");
    await expect("!document.querySelector('aside')");
    await run("rows()[1].click()");
    await expect("details.length===2");
    await run("details[1].finish()");
    await expect("document.querySelector('aside h3')?.innerText===details[1].id");
    await run("details[0].finish()");
    await run("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    assert.equal(await run("document.querySelector('aside h3')?.innerText===details[1].id"),true);
    await run("btn('关闭运行详情').click()");
    await expect("!document.querySelector('aside')");
    await run("rows()[0].click()");
    await expect("details.length===3");
    await run("details[2].reject(Error('unreadable'))");
    await expect("!document.querySelector('aside') && has('无法读取这条运行记录')");
    console.log('PASS project history paging, filtering, refresh, cancellation and stale results');
  }
  assert.deepEqual(errors, []);
  clearTimeout(timer);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
