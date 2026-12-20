// After npm run build:renderer --prefix desktop, run from the repository root:
// desktop/node_modules/.bin/electron desktop/test/onboarding.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onboarding-'));
const dist = path.resolve(__dirname, '../dist');
const output = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

app.whenReady().then(async () => {
  const assets = path.join(dist, 'assets');
  fs.copyFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith('.css'))), path.join(tmp, 'theme.css'));
  fs.cpSync(path.join(dist, 'mascots'), path.join(tmp, 'mascots'), { recursive: true });
  await require('esbuild').build({
    entryPoints: [path.join(__dirname, 'onboarding.fixture.jsx')],
    bundle: true, jsx: 'automatic', format: 'esm', outfile: path.join(tmp, 'fixture.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self';style-src 'self' 'unsafe-inline';connect-src 'none'">
    <link rel="stylesheet" href="theme.css"><body class="bg-canvas text-ink"><div id="root"></div>
    <script type="module" src="fixture.js"></script></body></html>`);
  const win = new BrowserWindow({ show:false, frame:false, width:980, height:640, enableLargerThanScreen:true,
    webPreferences: { sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false } });
  const run = js => win.webContents.executeJavaScript(js);
  await win.loadFile(path.join(tmp, 'index.html'));
  const step = async js => {
    await run(js);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  };
  const check = async js => assert(await run(js), js);
  const shot = async name => {
    await check("document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight");
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    await new Promise(resolve => setTimeout(resolve, 350));
    fs.writeFileSync(path.join(output, name + '.png'), (await win.capturePage()).toPNG());
  };
  const failures = [];
  const test = async (name, fn) => {
    try {
      await fn();
      console.log('PASS', name);
    } catch (error) {
      failures.push(name);
      console.error(name, error);
    }
  };

  for (const theme of ['light','dark']) {
    await step("document.documentElement.dataset.theme='" + theme + "'");
    await test(theme + ' / writable examples need confirmation', async () => {
      await step("showCase({full:true, input:'请先给方案'})");
      await check("el('[aria-label=消息示例]').innerText.includes('作品集首页')");
      await shot('chat-' + theme);
      await step("el('[aria-label=消息示例] button').click()");
      await check("document.activeElement === el('[aria-label=消息]')");
      await check("calls.length === 0 && document.activeElement.value.startsWith('请先给方案\\n生成一个个人作品集首页')");
      await step("el('[aria-label=发送]').click()");
      await check("calls.length === 1 && calls[0][0].includes('作品集首页')");
    });
    await test(theme + ' / read-only, offline, exhausted and local-only teams', async () => {
      for (const options of [
        {team:['qwen']}, {team:['qwen','gemini']},
        {team:['qwen','codex'], signals:{remaining:{codex:0}}},
        {team:['ollama','codex'], workMode:'local-only'},
      ]) {
        await step('showCase(' + JSON.stringify(options) + ')');
        await check("el('[aria-label=消息示例]').innerText.includes('大纲') && !document.body.innerText.includes('作品集首页')");
        await step("el('[aria-label=消息示例] button').click()");
        await check("calls.length === 0 && el('[aria-label=消息]').value.includes('大纲')");
      }
    });
    await test(theme + ' / summary follows assignment and keeps details accessible', async () => {
      await step("showCase({plan:true, team:['codex','claude'], isolation:'worktree'})");
      const preview = "el('[aria-label=执行前摘要]')";
      const info = await run(preview + '.innerText');
      for (const expected of ['Claude', '预计 2 次调用', 'index.html', 'styles/site.css', '隔离副本', '采纳后']) {
        assert(info.includes(expected), info);
      }
      assert(!info.includes('example.org') && info.split('index.html').length === 2);
      await check(preview + '.getBoundingClientRect().top >= 0 && ' + preview + '.getBoundingClientRect().bottom < innerHeight');
      await shot('plan-' + theme);
      await step("btn('任务明细与分工').click()");
      await step("var select = el('select[aria-label=搭建首页的负责人]');select.value='codex';select.dispatchEvent(new Event('change',{bubbles:true}))");
      await check(preview + ".innerText.includes('Codex') && calls.length === 0");
      await step("el('button[aria-expanded=false]').click()");
      await check("document.body.innerText.includes('执行说明') && calls.length === 0");
    });
    await test(theme + ' / uncertain, snapshot, full access and unavailable assignments', async () => {
      const preview = "el('[aria-label=执行前摘要]').innerText";
      await step("showCase({plan:true, team:['qwen'], blank:true})");
      await check(preview + ".includes('待分配') && !" + preview + ".includes('Claude') && btn('执行计划').disabled");
      await check(preview + ".includes('未列出具体文件') && " + preview + ".includes('位置待确认')");
      await step("showCase({plan:true, full:true, signals:{snapshotAvailable:true}})");
      await check(preview + ".includes('可选快照') && " + preview + ".includes('完全访问') && " + preview + ".includes('项目外')");
      await step("showCase({plan:true, isolation:'snapshot'})");
      await check(preview + ".includes('先写入快照')");
      await step("showCase({plan:true, signals:{snapshotAvailable:false}})");
      await check(preview + ".includes('直接写入原目录') && " + preview + ".includes('无法撤销') && calls.length === 0");
    });
  }
  assert.deepEqual(failures, []);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
