// npm --prefix desktop run build:renderer
// desktop/node_modules/.bin/electron desktop/test/plainReplies.electron.cjs [directory for screenshots]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-ui-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const timeout = setTimeout(() => app.exit(1), 60000);
app.on('will-quit', () => clearTimeout(timeout));
app
  .whenReady()
  .then(async () => {
    const assets = path.resolve(__dirname, '../dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((n) => n.endsWith('.css')),
      ),
      path.join(tmp, 'theme.css'),
    );
    await require('esbuild').build({
      entryPoints: [path.join(__dirname, 'plainReplies.fixture.jsx')],
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      outfile: path.join(tmp, 'view.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').split('<body>')[0];
    fs.writeFileSync(
      path.join(tmp, 'index.html'),
      html +
        '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./view.js"></script></body></html>',
    );
    const w = new BrowserWindow({
      width: 980,
      height: 640,
      show: false,
      frame: false,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
    });
    const wc = w.webContents;
    const errors = [];
    wc.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message);
    });
    await w.loadFile(path.join(tmp, 'index.html'));
    const run = (js) => wc.executeJavaScript(js);
    const step = async (js) => {
      await run('(()=>{' + js + '})()');
      await delay(65);
    };
    const check = async (condition) => {
      if (!(await run('!!(' + condition + ')')))
        throw Error(condition + '\n' + (await run('document.body.innerText.slice(0,900)')) + ' ' + errors);
    };
    const wait = async (condition) => {
      for (let n = 0; n < 80; n++) {
        if (await run('!!(' + condition + ')')) return;
        await delay(45);
      }
      await check(condition);
    };
    const enter = async () => {
      for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Enter' });
      await delay(90);
    };
    const shot = async (name) => {
      await delay(110);
      await check(
        '[...document.querySelectorAll("article")].every(a=>a.scrollWidth<=a.clientWidth+1 && a.querySelectorAll("button.bg-accent").length<=1 && a.getBoundingClientRect().bottom<=innerHeight+1)',
      );
      if (output) {
        fs.mkdirSync(output, { recursive: true });
        const file = (await w.capturePage()).resize({ width: w.getContentSize()[0] }).toPNG();
        fs.writeFileSync(path.join(output, name + '.png'), file);
      }
    };
    await wait('window.has && has("#lead","按商户搜索账单")');
    await check(
      'has("#lead","原项目未更新") && has("#lead","手机布局还没验证") && has("#work","检查失败") && !has("#work","全部检查通过") && has("#work","丢失原有筛选条件")',
    );
    await check('!has("main","src/") && !has("main","version-head") && !has("main","Token") && !actions.length');
    for (const [width, height] of [
      [980, 640],
      [1440, 900],
    ]) {
      w.setSize(width, height);
      for (const theme of ['light', 'dark']) {
        await step('document.documentElement.dataset.theme="' + theme + '"');
        await shot('replies-' + width + '-' + theme);
      }
    }
    await step('focusSummary("#lead","展开原始回复")');
    await enter();
    await wait('has("#lead","src/Search.tsx") && el("#lead [data-original-reply]")');
    await step(
      'const range=document.createRange();range.selectNodeContents(el("#lead [data-original-reply]"));const s=window.getSelection();s.removeAllRanges();s.addRange(range);',
    );
    await check('getSelection().toString().includes("src/Search.tsx") && document.activeElement.tagName==="SUMMARY"');
    await enter();
    await wait('!has("#lead","src/Search.tsx") && document.activeElement.innerText.includes("展开原始回复")');
    await step('focusSummary("#lead","展开原始回复")');
    await enter();
    await step('const saved=summary.content;summary.content="更新后的整段答复。";render();flags.saved=saved;');
    await wait('has("#lead","更新后的整段答复") && !has("#lead","src/Search.tsx")');
    await step('summary.content=flags.saved;render()');
    await step('focusSummary("#work","查看详情")');
    await enter();
    await wait(
      'has("#work","version-head") && has("#work","src/ledger.ts") && has("#work","Token") && has("#work","旧筛选条件被重置")',
    );
    await enter();
    await check('!has("#work","version-head") && !actions.length && document.activeElement.tagName==="SUMMARY"');
    await step(
      'button("#lead","审阅改动").click();button("#work","查看失败原因").click();button("#lead","检查详情").click();',
    );
    assert.deepEqual(await run('actions'), [
      ['delivery-id', 'changes'],
      ['round-id', 'checks'],
      ['delivery-id', 'checks'],
    ]);
    await step('flags.artifact=true;report.verification.files=["result.md"];render()');
    await wait('has("#lead","本地预览内容") && has("#work","本地预览内容")');
    await step('button("#lead","预览效果").click();button("#work","预览效果").click()');
    assert.deepEqual(await run('actions.slice(-2)'), [
      ['delivery-id', 'preview'],
      ['round-id', 'preview'],
    ]);
    await step('flags.artifact=false;flags.legacy=true;render()');
    await wait('button("#work","查看差异与审阅")');
    await step('button("#work","查看差异与审阅").click();button("#lead","丢弃本次改动").click()');
    assert.deepEqual(await run('actions.slice(-2)'), [
      ['review', 'round-id'],
      ['delivery-id', 'new-candidate', 'discard'],
    ]);
    await step('flags.legacy=false;report.published=true;report.outcome="completed";render()');
    await wait('has("#lead","已更新项目") && !button("#lead","审阅改动") && button("#lead","撤销本次改动")');
    await step('button("#lead","撤销本次改动").click()');
    assert.deepEqual(await run('actions.at(-1)'), ['delivery-id', 'new-candidate', 'undo']);
    await step(
      'report.published=false;report.outcome="reverted";summary.runId="different";round.answer="等待测试".repeat(150);render()',
    );
    await wait(
      'has("#work","旧版记录可能不完整") && has("#lead","已撤销") && !has("#lead","按商户搜索账单") && !button("#lead","查看成果")',
    );
    await step(
      'round.answerTruncated=true;round.answer="[已隐藏]";round.guidance=[{id:"i",status:"unknown",at:1,text:"指令"}];round.phase="waiting";round.message="等待登录确认";round.canReview=false;render()',
    );
    await check(
      'has("#work","已截断") && has("#work","已隐藏") && has("#work","送达状态未知") && has("#work","等待登录确认")',
    );
    await step(
      'report.outcome="failed";report.undoKey="saved";report.error="写入失败";report.cleanupWarning="部分文件无法撤销";report.reviewTaskIds=["未合并"];round.phase="interrupted";render()',
    );
    await check(
      'has("#lead","部分文件无法撤销") && has("#lead","写入失败") && has("#lead","未合并") && has("#lead","原项目中已有改动") && has("#work","不会自动重试")',
    );
    await step('round.phase="checking";round.checkProgress={name:"样式检查",index:2,total:3};render()');
    await check('has("#work","等待你确认") && has("#work","样式检查")');
    assert.deepEqual(errors, []);
    console.log(
      'PASS local Electron cards, light/dark at 980x640 and 1440x900, keyboard, selection, checks, version actions, recovery, preview, interruption and guidance',
    );
    w.destroy();
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
