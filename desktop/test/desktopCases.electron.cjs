// npm --prefix desktop run build:renderer, then
// desktop/node_modules/.bin/electron desktop/test/desktopCases.electron.cjs [screenshots]
const { app, BrowserWindow } = require('electron');
const { buildSync } = require('esbuild');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const temp = mkdtempSync(path.join(tmpdir(), 'desktop-cases-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData', temp);
app.dock?.hide();
const timer = setTimeout(() => {
  console.error('UI test timed out');
  app.exit(1);
}, 40000);
app.once('quit', () => {
  clearTimeout(timer);
  rmSync(temp, { recursive: true, force: true });
});
app
  .whenReady()
  .then(async () => {
    const assets = path.join(__dirname, '../dist/assets');
    copyFileSync(
      path.join(
        assets,
        readdirSync(assets).find((f) => f.endsWith('.css')),
      ),
      path.join(temp, 'theme.css'),
    );
    buildSync({
      entryPoints: [path.join(__dirname, 'desktopCases.fixture.jsx')],
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      outfile: path.join(temp, 'app.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const head = readFileSync(path.join(__dirname, '../index.html'), 'utf8').split('<body>')[0];
    writeFileSync(
      path.join(temp, 'index.html'),
      head +
        '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>',
    );
    const win = new BrowserWindow({
      width: 980,
      height: 640,
      frame: false,
      show: false,
      webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    await win.loadFile(path.join(temp, 'index.html'));
    const run = (script) => win.webContents.executeJavaScript(script);
    async function check(script) {
      for (let i = 0; i < 60; i++) {
        if (await run('Boolean(' + script + ')')) return;
        await delay(50);
      }
      throw Error(script + '\n' + (await run('document.body.innerText')));
    }
    const click = async (label) => {
      const b = 'button(' + JSON.stringify(label) + ')';
      await check(b + ' && !' + b + '.disabled');
      await run(b + '.click()');
      await delay(45);
    };
    const shot = async (theme) => {
      await run('document.documentElement.dataset.theme=' + JSON.stringify(theme));
      await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      await delay(160);
      await check(
        '[...document.querySelectorAll("dialog[open]")].every(e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().bottom<=innerHeight)',
      );
      if (output) {
        mkdirSync(output, { recursive: true });
        writeFileSync(
          path.join(output, 'cases-' + theme + '.png'),
          (await win.webContents.capturePage()).resize({ width: 980 }).toPNG(),
        );
      }
    };
    await check('window.button && button("项目用例")');
    await click('项目用例');
    await check('field() && button("保存当前步骤").disabled');
    await run('typeName("账单搜索")');
    await click('保存当前步骤');
    await check(
      'calls.length===1 && !JSON.stringify(calls[0]).includes("shot") && !JSON.stringify(calls[0]).includes("capture")',
    );
    await check('button("载入 账单搜索") && !field().value');
    await shot('light');
    await run('typeName("账单搜索")');
    await click('覆盖用例');
    await click('取消');
    await check('calls.length===1');
    await click('覆盖用例');
    await click('确认覆盖');
    await check('calls[1]?.expectedUpdatedAt===1');
    await click('载入 账单搜索');
    await check('loads.length===1 && loads[0].length===3 && loads[0][1].target==="账单" && !field()');
    console.log('PASS real React dialog, save, sanitized steps, confirm overwrite and load');
    await click('项目用例');
    await check('button("载入 账单搜索")');
    await shot('dark');
    await click('删除 账单搜索');
    await click('取消');
    await check('calls.length===2');
    await click('删除 账单搜索');
    await click('确认删除');
    await check('calls[2]?.remove && calls[2].expectedUpdatedAt===2 && !button("载入 账单搜索")');
    await run('change("slow")');
    await check('!field()');
    await click('项目用例');
    await check('window.deliver');
    await run('change("new")');
    await check('document.querySelectorAll("dialog[open]").length===1');
    await click('项目用例');
    await check('field()');
    await run('deliver()');
    await delay(100);
    await check('!button("载入 旧项目") && calls.length===3 && loads.length===1');
    await run('disable(true)');
    await check('!field() && button("项目用例").disabled');
    console.log('PASS explicit deletion, both themes, stale project response ignored and disabled controls');
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
