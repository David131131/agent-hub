// From the repository root, after npm run desktop:build
// desktop/node_modules/.bin/electron desktop/test/devPreview.electron.cjs [screenshots] [optional-vue-node_modules]
const { app, BrowserWindow, ipcMain, dialog, protocol } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { buildSync } = require('esbuild');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-dev-preview-')));
const project = path.join(tmp, 'react example');
const vueModules = process.argv[3] && path.resolve(process.argv[3]);
const output = process.argv[2] && path.resolve(process.argv[2]);
const desktop = path.resolve(__dirname, '..');
const save = (name, data) => fs.writeFileSync(path.join(tmp, name), data);
const put = (name, data) => fs.writeFileSync(path.join(project, name), data);
app.setPath('userData', tmp);
app.dock?.hide();
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
let page, win, token;
const timeout = setTimeout(() => {
  console.error('Preview timed out');
  app.exit(1);
}, 90000);
app.on('will-quit', () => {
  clearTimeout(timeout);
  page?.close();
});
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function fixture() {
  fs.mkdirSync(project);
  fs.cpSync(path.join(desktop, 'node_modules'), path.join(project, 'node_modules'), {
    recursive: true,
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (file) => !['electron', '.vite', '.vite-temp', '.bin'].includes(path.basename(file)),
  });
  put(
    'package.json',
    JSON.stringify({ type: 'module', scripts: { dev: 'vite' }, dependencies: { vite: '^6', react: '^19' } }),
  );
  put('vite.config.js', "import react from '@vitejs/plugin-react'; export default { plugins:[react()] };");
  put('.env', 'VITE_PRIVATE_NOT_FOR_PREVIEW=private-fixture');
  put(
    'index.html',
    '<!doctype html><html><meta charset="UTF-8"><body style="margin:0"><div id="root"></div><script type="module" src="/main.jsx"></script>',
  );
  put(
    'main.jsx',
    'import {createRoot} from "react-dom/client"; import Card from "./Card.jsx";createRoot(document.getElementById("root")).render(<Card/>);',
  );
  put('static.html', '<h1>Static page</h1><script>document.title="interactive"</script>');
  const assets = path.join(desktop, 'dist/assets');
  fs.copyFileSync(
    path.join(
      assets,
      fs.readdirSync(assets).find((f) => f.endsWith('.css')),
    ),
    path.join(tmp, 'app.css'),
  );
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents:
        'export {PageView} from "./electron/pageView";export {projectPreviews} from "./electron/projectPreview";',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(tmp, 'native.cjs'),
  });
  buildSync({
    stdin: {
      resolveDir: desktop,
      loader: 'jsx',
      contents: `
      import {createRoot} from 'react-dom/client';
      import {ProjectPreviewDialog} from './src/components/ProjectPreview';
      const root=createRoot(document.getElementById('app'));
      window.showPreview=()=>root.render(<ProjectPreviewDialog title="示例项目" dir={${JSON.stringify(project)}} cid="test"
        artifacts={[]} close={()=>root.render(null)} onAttach={file=>{window.draft={type:file.type,size:file.size}}}/>);
      window.showPreview();
    `,
    },
    bundle: true,
    jsx: 'automatic',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: path.join(tmp, 'ui.js'),
  });
  save(
    'preload.cjs',
    `
    const {contextBridge,ipcRenderer}=require("electron");
    const api={onPageExit(fn){const cb=(_e,...args)=>fn(...args);ipcRenderer.on('hub:pageExit',cb);return ()=>ipcRenderer.removeListener('hub:pageExit',cb)}};
    for(const name of ['projectPreviews','startDevPage','devPageStatus','resizePage','closePage','savePage','capturePage','openPage'])
      api[name]=(...args)=>ipcRenderer.invoke(name,...args);
    contextBridge.exposeInMainWorld('agentHub',api);
  `,
  );
  save(
    'app.html',
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="app.css"><body class="bg-canvas text-ink"><div id="app"></div><script type="module" src="ui.js"></script></body></html>',
  );
}

function card(label) {
  put(
    'Card.jsx',
    `import {useState} from 'react';
    export default function Card() {
      const [n,set]=useState(0);
      return <main style={{minHeight:'100vh',boxSizing:'border-box',padding:'9vw',fontFamily:'system-ui',background:'#edf3e8',color:'#214333'}}>
        <div style={{borderBottom:'1px solid #77927a',paddingBottom:18,fontSize:14,letterSpacing:3}}>FIELD NOTES　/　01</div>
        <h1 style={{fontSize:'clamp(34px,7vw,72px)',marginBottom:8}}>${label}</h1>
        <p>从街角出发，记录沿途的树和风。</p>
        <button style={{padding:'12px 26px',border:0,borderRadius:30,background:'#214333',color:'white'}} onClick={()=>set(n+1)}>已读 {n}</button>
        <span id="private">{import.meta.env.VITE_PRIVATE_NOT_FOR_PREVIEW}</span>
      </main>
    }`,
  );
}

async function wait(check, label) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await delay(80);
  }
  throw Error('Timed out: ' + label);
}
const host = (js) => win.webContents.executeJavaScript(js);
const child = () => win.contentView.children[0]?.webContents;
const embedded = (js) => child().executeJavaScript(js);
const button = (label) =>
  '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===' +
  JSON.stringify(label) +
  '||b.ariaLabel===' +
  JSON.stringify(label) +
  ')';
async function click(label) {
  await wait(() => host('!!(' + button(label) + ') && !' + button(label) + '.disabled'), label);
  await host(button(label) + '.click()');
  await delay(180);
}
async function shot(name, includePage = true) {
  if (!output) return;
  await delay(300);
  fs.mkdirSync(output, { recursive: true });
  // Chromium captures a BrowserWindow and its native child surface separately.
  // Put the two unmodified captures at their measured bounds for the test artifact.
  const frame = await win.capturePage();
  if (!includePage) {
    fs.writeFileSync(path.join(output, name + '.png'), frame.toPNG());
    return;
  }
  const bytes = Buffer.from(await page.capture(token));
  fs.writeFileSync(path.join(output, name + '-page.png'), bytes);
  const { nativeImage } = require('electron');
  const view = win.contentView.children[0].getBounds();
  const surface = nativeImage.createFromBuffer(frame.toPNG());
  const { width, height } = surface.getSize();
  const scale = width / win.getContentBounds().width;
  const pixels = surface.toBitmap();
  const childImage = nativeImage.createFromBuffer(bytes);
  const bitmap = childImage.toBitmap();
  const { width: w, height: h } = childImage.getSize();
  const bounds = await host('document.querySelector("[data-preview-viewport]").getBoundingClientRect().toJSON()');
  assert.ok(Math.abs(view.x - bounds.x) <= 1 && Math.abs(view.y - bounds.y) <= 1);
  assert.ok(Math.abs(w - view.width * scale) <= 2 && Math.abs(h - view.height * scale) <= 2);
  const x = Math.round(view.x * scale),
    y = Math.round(view.y * scale);
  assert.ok(x + w <= width && y + h <= height);
  for (let row = 0; row < h; row++) bitmap.copy(pixels, ((row + y) * width + x) * 4, row * w * 4, (row + 1) * w * 4);
  const capture = nativeImage.createFromBitmap(pixels, { width, height });
  fs.writeFileSync(path.join(output, name + '.png'), capture.resize({ width: 1230 }).toPNG());
}

app
  .whenReady()
  .then(async () => {
    fixture();
    card('周末漫步');
    const { PageView, projectPreviews } = require(path.join(tmp, 'native.cjs'));
    page = new PageView();
    win = new BrowserWindow({
      width: 1230,
      height: 800,
      show: false,
      frame: false,
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(tmp, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const root = async () => project;
    let approvals = 0;
    dialog.showMessageBox = async (_win, opts) => {
      assert.match(opts.detail, /--host 127\.0\.0\.1 --port \d+ --strictPort/);
      assert.equal(opts.cancelId, 0);
      approvals++;
      return { response: 1 };
    };
    dialog.showSaveDialog = async () => ({ filePath: path.join(tmp, 'capture.png'), canceled: false });
    const methods = {
      projectPreviews: () => projectPreviews(project),
      startDevPage: (req) => {
        token = req.token;
        return page.startDev(win, req, root, () => 'ask');
      },
      openPage: (req) => {
        token = req.token;
        return page.open(win, req, root);
      },
      devPageStatus: (t) => page.status(t),
      resizePage: (t, b) => page.resize(t, b),
      closePage: (t) => page.close(t),
      capturePage: (t) => page.capture(t),
      savePage: (t) => page.save(t),
    };
    for (const [name, fn] of Object.entries(methods))
      ipcMain.handle(name, (event, ...args) => {
        assert.equal(event.sender, win.webContents);
        return fn(...args);
      });
    win.on('hide', () => page.close());
    win.showInactive();
    await win.loadFile(path.join(tmp, 'app.html'));
    await wait(() => host('!!' + button('启动开发预览')), 'initial preview');
    await shot('01-before-start', false);
    assert.equal(approvals, 0);
    await click('启动开发预览');
    await wait(() => child() && embedded('document.body?.innerText.includes("周末漫步")'), 'React');
    assert.equal(approvals, 1);
    const url = child().getURL();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(
      await embedded('typeof window.agentHub+":"+typeof window.require+":"+typeof window.process'),
      'undefined:undefined:undefined',
    );
    assert.equal(await embedded('document.getElementById("private").textContent'), '');
    let requests = 0;
    const outside = require('node:http').createServer((req, res) => {
      requests++;
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end();
    });
    await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve));
    try {
      assert.equal(
        await embedded('fetch("http://127.0.0.1:' + outside.address().port + '/").then(()=>false,()=>true)'),
        true,
      );
      assert.equal(requests, 0);
    } finally {
      outside.close();
    }
    await assert.rejects(page.capture('stale'));
    await shot('02-desktop');
    await embedded('document.querySelector("button").click()');
    await click('对比');
    await wait(() => host('!!document.querySelector("img[alt=对照画面]")'), 'pinned');
    card('城市漫游');
    await wait(
      () => embedded('document.body.innerText.includes("城市漫游") && document.body.innerText.includes("已读 1")'),
      'React HMR with state preserved',
    );
    await shot('03-compare');
    console.log('PASS Vite + React HMR, state, native prompt, isolated view, comparison');
    await click('结束对比');
    await click('平板');
    await wait(() => embedded('innerWidth === 768'), 'tablet');
    await shot('04-tablet');
    await click('手机');
    await wait(() => embedded('innerWidth === 390'), 'mobile');
    await click('截图');
    await wait(() => fs.existsSync(path.join(tmp, 'capture.png')), 'save PNG');
    assert.equal(fs.readFileSync(path.join(tmp, 'capture.png')).subarray(1, 4).toString(), 'PNG');
    await click('服务日志');
    await shot('05-phone-logs');
    await click('重启');
    await wait(
      () => child() && child().getURL() !== url && embedded('document.body.innerText.includes("城市漫游")'),
      'restart',
    );
    assert.equal(approvals, 2);
    await assert.rejects(fetch(url));
    const hiddenURL = child().getURL();
    win.hide();
    await wait(() => !child(), 'hide stops preview');
    win.showInactive();
    await wait(() => host('document.body.innerText.includes("预览已停止")'), 'stopped message on reopen');
    await assert.rejects(fetch(hiddenURL));
    await click('重启');
    await wait(() => child() && embedded('document.body.innerText.includes("城市漫游")'), 'resume after hide');
    assert.equal(approvals, 3);
    const restarted = child().getURL();
    await click('附到聊天');
    await wait(() => host('window.draft?.type==="image/png" && window.draft.size>500'), 'attachment');
    await wait(() => !child(), 'auto close');
    await assert.rejects(fetch(restarted));
    console.log('PASS device sizes, screenshot, attachment, hide/reopen, restart and port release');
    await host('showPreview()');
    await wait(() => host('!!' + button('启动开发预览')), 'reopen');
    await host('[...document.querySelectorAll("button")].find(b=>b.title==="static.html").click()');
    await wait(() => child()?.getURL().startsWith('hub-preview://'), 'static');
    assert.notEqual(child().getTitle(), 'interactive');
    await assert.rejects(embedded('1 + 1'));
    await click('开启交互');
    await wait(() => child() && embedded('document.title==="interactive"'), 'static interactions');
    await click('关闭项目预览');
    await wait(() => !child(), 'closed');
    console.log('PASS static sandbox and explicit interactions');
    if (vueModules) {
      fs.cpSync(vueModules, path.join(project, 'node_modules'), {
        recursive: true,
        mode: fs.constants.COPYFILE_FICLONE,
        filter: (file) => path.basename(file) !== '.bin',
      });
      put(
        'package.json',
        JSON.stringify({ type: 'module', scripts: { dev: 'vite' }, dependencies: { vite: '^6', vue: '^3' } }),
      );
      put('vite.config.js', "import vue from '@vitejs/plugin-vue'; export default {plugins:[vue()]};");
      put(
        'index.html',
        '<!doctype html><meta charset="UTF-8"><div id="app"></div><script type="module" src="/main.js"></script>',
      );
      put('main.js', 'import {createApp} from "vue";import App from "./App.vue";createApp(App).mount("#app");');
      const vue = (title) =>
        put(
          'App.vue',
          `<script setup>import {ref} from 'vue';const count=ref(0)</script>
      <template><main><small>VUE  /  01</small><h1>${title}</h1><button @click="count++">稍后阅读 {{count}}</button></main></template>
      <style>body{margin:0;font-family:system-ui;background:#e8f4f9;color:#194a67}main{padding:10vw}h1{font-size:7vw}small{letter-spacing:3px}button{padding:12px 24px;border-radius:30px;border:none;background:#194a67;color:white}</style>`,
        );
      vue('海边记事');
      await host('showPreview()');
      await click('启动开发预览');
      await wait(() => child() && embedded('document.body.innerText.includes("海边记事")'), 'Vue page');
      const vueURL = child().getURL();
      await embedded('document.querySelector("button").click()');
      vue('海边的清晨');
      await wait(
        () =>
          embedded('document.body.innerText.includes("海边的清晨") && document.body.innerText.includes("稍后阅读 1")'),
        'Vue HMR',
      );
      await shot('06-vue');
      await click('停止');
      await wait(() => !child(), 'Vue stopped');
      await assert.rejects(fetch(vueURL));
      console.log('PASS Vue SFC and HMR with state preserved, explicit stop releases port');
    }
    app.quit();
  })
  .catch(async (error) => {
    console.error(error);
    try {
      console.error(await host('document.body.innerText.slice(-850)'));
    } catch {}
    try {
      console.error(page.status(token));
    } catch {}
    try {
      console.error(await embedded('document.body.innerText.slice(-500)'));
    } catch {}
    page?.close();
    await delay(250);
    win?.destroy();
    app.exit(1);
  });
