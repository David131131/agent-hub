// After npm run build:renderer --prefix desktop, run from the repository root:
// desktop/node_modules/.bin/electron desktop/test/liveStudio.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liveStudio-'));
const dist = path.resolve(__dirname, '../dist');
const output = process.argv[2] && path.resolve(process.argv[2]);
if (process.env.STUDIO_REDUCED) app.commandLine.appendSwitch('force-prefers-reduced-motion');
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

app.whenReady().then(async () => {
  const assets = path.join(dist, 'assets');
  fs.copyFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.startsWith('index-') && f.endsWith('.css'))), path.join(tmp, 'theme.css'));
  fs.cpSync(path.join(dist, 'mascots'), path.join(tmp, 'mascots'), { recursive: true });
  await require('esbuild').build({
    entryPoints: [path.join(__dirname, 'liveStudio.fixture.jsx')],
    bundle: true, jsx: 'automatic', format: 'esm', outfile: path.join(tmp, 'fixture.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self';style-src 'self' 'unsafe-inline';connect-src 'none'">
    <link rel="stylesheet" href="theme.css"><body class="bg-canvas text-ink"><div id="root"></div>
    <script type="module" src="fixture.js"></script></body></html>`);
  const win = new BrowserWindow({ show:false, frame:false, width:980, height:640, enableLargerThanScreen:true,
    webPreferences: { sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false } });
  const run = js => win.webContents.executeJavaScript(js).catch(err => { throw new Error('Studio check failed: ' + js, { cause: err }); });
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
    const bounds = await run(`(() => {
      const live = el('[aria-label=实时进度]');
      if (!live) return null;
      const rect = live.getBoundingClientRect();
      return { x: Math.floor(rect.x) - 16, y: 0, width: Math.ceil(rect.width) + 32, height: Math.ceil(rect.bottom) + 16 };
    })()`);
    const image = bounds ? await win.capturePage(bounds) : await win.capturePage();
    fs.writeFileSync(path.join(output, name + '.png'), image.toPNG());
  };
  const layout = async () => {
    await check("[...document.querySelectorAll('[data-studio-task], [aria-label=实时进度], [aria-label=成员工作区]')].every(n=>n.scrollWidth<=n.clientWidth+1)");
    await check("!el('button button, button summary, button [data-control]')");
  };
  const reduced = await run("matchMedia('(prefers-reduced-motion: reduce)').matches");
  if (process.env.STUDIO_REDUCED) assert(reduced);
  for (const theme of ['light','dark']) {
    await step("document.documentElement.dataset.theme='"+theme+"';events.length=0;render()");
    await check("!el('[aria-label=成员工作区]') && el('[aria-label=实时进度]').offsetHeight <= 44");
    await shot('strip-' + theme);
    await step("button('实时进度').click()");
    await layout();
    await check("document.querySelectorAll('[data-studio-task]').length===7 && !events.length");
    await check("card('api').innerText.includes('近期工具记录 3 条') && card('api').innerText.includes('2 个文件')");
    await check("card('test').innerText.includes('等待前置任务 api') && card('layout').innerText.includes('用户已暂停')");
    await check("card('copy').innerText.includes('首页要展示哪个邮箱') && !card('copy').innerText.includes('无输出')");
    await check("card('audit').innerText.includes('分钟无输出') && !card('layout').innerText.includes('无输出')");
    await check("card('assets').innerText.includes('执行超时') && !document.body.innerText.match(/PRIVATE_ERROR|RAW_OUTPUT|[0-9]+%/)");
    await check("!card('theme').textContent.includes('obsolete.css') && card('theme').innerText.includes('colors.css')");
    await shot('live-' + theme);
    if (reduced) {
      await check("!!card('api').querySelector('img[src*=typing1]')");
      await check("new Promise(resolve=>{const img=card('api').querySelector('img');const obs=new MutationObserver(()=>{obs.disconnect();resolve(false)});obs.observe(img,{attributes:true,attributeFilter:['src']});setTimeout(()=>{obs.disconnect();resolve(true)},1250)})");
    }
    await step("el('[data-control=copy]').click(); el('[data-control=api]').click()");
    assert.deepEqual(await run('events.slice()'), ['control-copy','control-api']);
    await check("!el('[aria-label=关闭抽屉]')");
    await step("card('api').querySelector('summary').click()");
    await check("card('api').innerText.includes('src/filter.ts') && card('api').innerText.includes('编辑文件')");
    await shot('activity-' + theme);
    await step("el('[data-task=api]').click()");
    await check("!!el('[aria-label=关闭抽屉]') && document.body.innerText.includes('RAW_OUTPUT_ONLY_IN_LOG')");
    await step("el('[aria-label=关闭抽屉]').click(); el('[data-task=copy]').click(); button('看板').click()");
    assert.deepEqual(await run('events.slice(-2)'), ['request-ask-copy','board']);
    await step("render({scenario:'waiting',width:430})");
    await layout();
    await check("!!card('copy') && !document.body.innerText.includes('无输出')");
    await shot('narrow-' + theme);
    await step("render({scenario:'control',width:430})");
    await layout();
    await check("['暂停中','已暂停','受阻','停止中','控制不可用','等待第 1 次重试','请核对执行权限'].every(label=>document.body.innerText.includes(label))");
    await check("!card('retry').innerText.includes('无输出') && !card('paused').querySelector('img[src*=typing]')");
    await step("render({scenario:'lead',controls:false})");
    await check("document.body.innerText.includes('分析需求') && !el('[data-task]')");
    await step("render({scenario:'meeting'}); el('[aria-label=成员工作区] button').click()");
    await check("events.at(-1)==='request-ask-copy'");
    await step("render({board:true,width:980})");
    await layout();
    await check("el('[role=progressbar]').getAttribute('aria-valuemax')==='7' && el('[role=progressbar]').getAttribute('aria-valuenow')==='2'");
    await check("!el('.studio-character[aria-label*=Gemini] img').src.includes('typing')");
    await shot('board-' + theme);
    await step("events.length=0;el('[data-control=api]').click();el('[data-control=copy]').click()");
    await check("!el('[aria-label=关闭抽屉]') && events.join(',')==='control-api,control-copy'");
    await step("button('按状态').click();el('[data-task=copy]').click()");
    await check("events.at(-1)==='request-ask-copy' && document.querySelectorAll('[data-task]').length===7");
    await step("button('按 Agent').click(); el('[data-task=api]').click()");
    await check("!!el('[aria-label=关闭抽屉]')");
    await step("el('[aria-label=关闭抽屉]').click();render({board:true,scenario:'paused',controls:false})");
    await check("!el('[data-control]') && !el('.studio-character img').src.includes('typing') && document.body.innerText.includes('已暂停')");
    await step("render({board:true,mode:'off',width:620})");
    await check("!el('[aria-label=像素工位]') && !el('[data-studio-task] img')");
    await layout();
    await step("events.length=0;render({board:true,width:980,controls:'real'});button('按批次').click()");
    await layout();
    await shot('tasks-' + theme);
    await step("button('换人').click()");
    await check("el('dialog[open]') && button('确认交接').disabled && !events.length");
    await step("{const select=el('dialog select');select.value='claude';select.dispatchEvent(new Event('change',{bubbles:true}))}");
    await check("el('dialog').innerText.includes('Sonnet') && !button('确认交接').disabled && !events.length");
    await shot('transfer-' + theme);
    await step("button('确认交接').click()");
    await check("events.length===1 && events[0].taskId==='api' && events[0].agent==='claude' && events[0].action==='handoff'");
    await step("[...card('layout').querySelectorAll('button')].find(b => b.innerText.trim()==='停止此项').click()");
    await step("button('取消').click()");
    await check("events.length===1 && !el('dialog[open]')");
    await step("button('继续').click()");
    await check("events.length===2 && events[1].action==='resume' && events[1].taskId==='layout'");
    console.log('PASS',theme,'task cards, activity, controls, assistance, diagnostics, grouping, narrow layout');
  }
  console.log('Reduced motion:',reduced);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
