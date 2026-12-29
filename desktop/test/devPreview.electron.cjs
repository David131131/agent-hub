// From the repository root, after npm run desktop:build
// desktop/node_modules/.bin/electron desktop/test/devPreview.electron.cjs [screenshots] [optional-vue-node_modules] [optional-next-node_modules]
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
const nextModules = process.argv[4] && path.resolve(process.argv[4]);
const output = process.argv[2] && path.resolve(process.argv[2]);
const desktop = path.resolve(__dirname, '..');
const save = (name, data) => fs.writeFileSync(path.join(tmp, name), data);
const put = (name, data) => fs.writeFileSync(path.join(project, name), data);
app.setPath('userData', tmp);
app.dock?.hide();
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
let page, win, token, manager;
const timeout = setTimeout(() => {
  console.error('Preview timed out');
  app.exit(1);
}, 180000);
app.on('will-quit', () => {
  clearTimeout(timeout);
  void manager?.dispose();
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
      require('./rendererStyle.cjs')(assets),
    ),
    path.join(tmp, 'app.css'),
  );
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents:
        'export {deliveryBrowser} from "./electron/checks/delivery";export {nodeExecutable} from "./electron/runtime/nodeHost";export {RuntimeManager,webProvider} from "./electron/runtime/manager";export {PageView} from "./electron/pageView";export {projectPreviews} from "./electron/projectPreview";',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    define: { 'import.meta.url': JSON.stringify(require('node:url').pathToFileURL(path.join(tmp, 'native.cjs')).href) },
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

async function checkDelivery({ deliveryBrowser }) {
  const original = dialog.showMessageBox;
  const prompts = [];
  let saved;
  const visit = deliveryBrowser(project, { remember: (_dir, run) => (saved = run.report) }, () => win);
  const args = { dir: project, runId: '20261220-191919-aaaa', files: ['Card.jsx'], round: 0, progress() {} };
  const component = `import {useState} from 'react';
    export default function Card() {
      const [n, set] = useState(0);
      return <button type="button" onClick={() => set(n + 1)}>计数 {n}</button>
    }`;
  put('Card.jsx', component);
  try {
    dialog.showMessageBox = async (_owner, options) => {
      prompts.push(options);
      return { response: prompts.length === 1 ? 0 : 1 };
    };
    const denied = await visit(args);
    assert.equal(prompts.length, 1);
    assert.equal(denied.checks[0].state, 'skipped');
    assert.equal(denied.select, undefined);
    const result = await visit(args);
    assert.deepEqual(prompts.map((p) => p.buttons[1]), ['创建副本', '创建副本', '信任并启动']);
    assert.ok(prompts.every((p) => p.defaultId === 0 && p.cancelId === 0));
    const [, cwd, command] = prompts[2].detail.split('\n\n');
    assert.notEqual(cwd, project);
    assert.match(cwd, /agent-hub-trial-/);
    assert.match(command, /127\.0\.0\.1/);
    assert.equal(fs.existsSync(cwd), false);
    assert.equal(fs.readFileSync(path.join(project, 'Card.jsx'), 'utf8'), component);
    result.select?.();
    assert.ok(saved?.steps.some((s) => s.title === '计数按钮' && s.state === 'passed'), JSON.stringify(result.checks));
    assert.ok(!result.checks.some((c) => c.state === 'failed'), JSON.stringify(result.checks));
    console.log('PASS delivery Vite consent, disposable copy, React counter, evidence and cleanup');
  } finally {
    dialog.showMessageBox = original;
    card('城市漫游');
  }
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

async function checkRuntimes({ RuntimeManager, webProvider, nodeExecutable }) {
  const api = path.join(tmp, 'api');
  fs.mkdirSync(api);
  fs.writeFileSync(
    path.join(api, 'api.cjs'),
    `
    const schema={openapi:'3.1.0',info:{title:'城市漫步 API',version:'1.0'},paths:{
      '/walks':{get:{summary:'查看散步路线'},post:{summary:'保存新路线'}},
      '/walks/{id}':{get:{summary:'查看路线详情'},delete:{summary:'移除已保存的路线'}},
      '/places':{get:{summary:'查看沿途地点'}}
    }};
    require('node:http').createServer((req,res)=>{
      if(req.url==='/openapi.json')return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(schema));
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end('<!doctype html><meta charset="utf-8"><div id="swagger-ui"></div>');
    }).listen(+process.env.PORT,process.env.HOST);
  `,
  );
  const simulator = {
    async inspect(root) {
      return root === api
        ? [{ kind: 'fastapi', web: true, fingerprint: 'fixture', title: 'API', entry: 'api.cjs' }]
        : [];
    },
    async prepare(ctx, det) {
      const executable = await nodeExecutable(ctx.root);
      return {
        executable,
        args: [path.join(ctx.root, det.entry)],
        cwd: ctx.root,
        ready: 'http',
        docsPath: '/docs',
        fingerprint: det.fingerprint,
      };
    },
  };
  manager = new RuntimeManager({
    providers: [webProvider, simulator],
    root: async (s) => s.dir,
    permission: () => 'ask',
    confirm: async () => true,
  });
  const run = async (dir, kind) => {
    const det = (await manager.detect({ dir })).find((d) => d.kind === kind);
    assert.ok(det);
    assert.equal(det.unavailable, undefined);
    const { id } = await manager.start({ dir, kind, fingerprint: det.fingerprint });
    try {
      await manager.waitForWeb(id);
    } catch (e) {
      console.error(manager.status(id));
      throw e;
    }
    return id;
  };
  const bounds = { x: 40, y: 72, width: 900, height: 590 };
  const capture = async (name) => {
    await delay(300);
    const bytes = Buffer.from(await page.capture(token));
    assert.ok(bytes.length > 6000);
    if (output) fs.writeFileSync(path.join(output, name + '.png'), bytes);
  };
  const [vite, docs] = await Promise.all([run(project, 'vite'), run(api, 'fastapi')]);
  const endpoint = manager.webEndpoint(vite),
    doc = manager.webEndpoint(docs, true);
  token = 'runtime-vite';
  await page.showRuntime(win, token, bounds, endpoint);
  await wait(() => embedded('document.querySelector("button")!==null'), 'managed Vite');
  await assert.rejects(page.showRuntime(win, 'other', bounds, { ...endpoint, url: doc.url }));
  assert.equal(await embedded('typeof window.require+":"+typeof window.agentHub'), 'undefined:undefined');
  assert.equal(await embedded('fetch(' + JSON.stringify(doc.url) + ').then(()=>false,()=>true)'), true);
  await capture('07-runtime-vite');
  page.close(token);
  assert.equal(manager.status(vite).phase, 'running');
  assert.equal((await fetch(endpoint.url)).status, 200);
  token = 'runtime-api';
  await page.showRuntime(win, token, bounds, doc);
  await wait(() => embedded('document.body.innerText.includes("查看路线详情")'), 'local API docs');
  assert.equal(await embedded('document.querySelectorAll("section").length'), 5);
  await capture('08-api-docs');
  await manager.stopProject(api);
  await wait(() => !child(), 'stop closes API view');
  await assert.rejects(page.capture(token));
  await assert.rejects(fetch(doc.url));
  assert.equal(manager.status(vite).phase, 'running');
  await manager.stop(vite);
  await assert.rejects(fetch(endpoint.url));
  console.log(
    'PASS managed Vite, concurrent local API fixture, offline docs, exact origin, capture, detach and stopProject',
  );
  if (nextModules) {
    const root = path.join(tmp, 'next example');
    const modules = path.join(root, 'node_modules');
    // Copy only installed dependency packages. Never import or run an existing application.
    const include = new Set();
    function copy(name) {
      assert.match(name, /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i);
      if (include.has(name)) return;
      include.add(name);
      const src = path.join(nextModules, name);
      const dst = path.join(modules, name);
      assert.equal(fs.realpathSync(src), src);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, {
        recursive: true,
        mode: fs.constants.COPYFILE_FICLONE,
        filter: (p) => !fs.lstatSync(p).isSymbolicLink(),
      });
      const pkg = JSON.parse(fs.readFileSync(path.join(dst, 'package.json'), 'utf8'));
      for (const dep of Object.keys(pkg.dependencies ?? {})) {
        if (!fs.existsSync(path.join(dst, 'node_modules', dep))) copy(dep);
      }
    }
    for (const name of [
      'react',
      'react-dom',
      'next',
      '@next/swc-' +
        process.platform +
        '-' +
        process.arch +
        (process.platform === 'win32' ? '-msvc' : process.platform === 'linux' ? '-gnu' : ''),
    ])
      copy(name);
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'hub-next-fixture',
        private: true,
        scripts: { dev: 'next dev' },
        dependencies: { next: '*', react: '*', 'react-dom': '*' },
      }),
    );
    fs.mkdirSync(path.join(root, 'pages'));
    const update = (title) =>
      fs.writeFileSync(
        path.join(root, 'pages/index.js'),
        `
    import {useEffect,useState} from "react";
    export default function Home(){
      const [count,set]=useState(0);
      useEffect(()=>{document.getElementById('count').dataset.hydrated='true'},[]);
      return <main style={{background:'#f6f0e5',color:'#243e35',minHeight:'100vh',padding:'9vw',boxSizing:'border-box',fontFamily:'system-ui'}}>
        <style>{'body{margin:0}'}</style>
        <small style={{letterSpacing:3}}>NEXT.JS  /  03</small>
        <h1 style={{fontSize:'7vw',margin:'4vw 0'}}>${title}</h1>
        <button id="count" onClick={()=>set(count+1)} style={{background:'#235440',color:'#fff',border:0,padding:'12px 24px',borderRadius:25,fontSize:16}}>收藏路线 {count}</button>
      </main>
    }`,
      );
    update('周末去哪里');
    const id = await run(root, 'next');
    const site = manager.webEndpoint(id);
    token = 'runtime-next';
    // A hidden surface may connect HMR but never run Next's first animation frame.
    win.hide();
    await assert.rejects(page.showRuntime(win, token, bounds, site), /主窗口/);
    assert.equal(child(), undefined);
    win.show();
    await wait(() => win.isVisible() && host('document.visibilityState === "visible"'), 'visible host');
    try {
      const report = (_event, contents) => {
        contents.on('console-message', event => {
          if (event.level === 'error') console.warn('Next test renderer', event.message.slice(0, 320));
        });
      };
      app.once('web-contents-created', report);
      await page.showRuntime(win, token, bounds, site);
      await wait(() => embedded('document.visibilityState === "visible"'), 'Next child visible');
      await wait(() => embedded('!!document.getElementById("count")'), 'Next first paint');
      await wait(() => embedded('document.getElementById("count")?.dataset.hydrated==="true"'), 'Next hydration');
      await embedded('document.getElementById("count").click()');
      await wait(() => embedded('document.getElementById("count")?.textContent==="收藏路线 1"'), 'Next state');
      // Turbopack subscribes to route changes asynchronously after hydration.
      await delay(1500);
      update('从河边到旧街');
      await wait(
        () =>
          embedded(
            'document.body.innerText.includes("从河边到旧街") && document.body.innerText.includes("收藏路线 1")',
          ),
        'Next HMR',
      );
      await capture('09-runtime-next');
    } catch (e) {
      console.error(manager.status(id));
      console.error(await embedded('({ visibility: document.visibilityState, display: getComputedStyle(document.body).display })').catch(()=>null));
      throw e;
    }
    await manager.dispose();
    await wait(() => !child(), 'dispose closes Next view');
    await assert.rejects(fetch(site.url));
    console.log('PASS real Next dev, hydration, HMR preserving state, screenshot and process tree disposal');
  }
  await manager.dispose();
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
    await checkDelivery(require(path.join(tmp, 'native.cjs')));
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
    await checkRuntimes(require(path.join(tmp, 'native.cjs')));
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
    await manager?.dispose();
    await delay(250);
    win?.destroy();
    app.exit(1);
  });
