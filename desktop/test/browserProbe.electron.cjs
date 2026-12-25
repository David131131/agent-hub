// From the repo root: desktop/node_modules/.bin/electron desktop/test/browserProbe.electron.cjs [output]
const { app, BrowserWindow, protocol, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { buildSync } = require('esbuild');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-browser-check-')));
app.setPath('userData', tmp);
app.dock?.hide();
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
const out = process.argv[2] && path.resolve(process.argv[2]);
const bounds = { x: 10, y: 58, width: 780, height: 610 };
const root = path.join(tmp, 'project');
let host,
  first,
  second,
  server,
  failed = false;
const html = `<!doctype html><html lang="zh"><meta charset=utf-8><title>步行笔记</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f4ee;color:#1e4036;font:16px/1.5 system-ui}
main{max-width:920px;margin:auto;padding:36px 6vw;min-height:1320px}
header{font-weight:650;font-size:13px;letter-spacing:2px}h1{font-size:clamp(32px,5vw,52px);margin:18px 0}
section{border-radius:21px;background:white;padding:23px;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
button,input{background:#e8f0eb;border:0;color:#173a30;border-radius:12px;padding:10px 15px;font:inherit}
button{cursor:pointer}#count{background:#185340;color:white}input[type=search]{width:100%}
footer{margin:40px 0;padding-top:22px;border-top:1px solid #8e9d96}
#drag,#drop{border:1px dashed;padding:6px 16px;border-radius:12px}
@media(prefers-color-scheme:dark){body{background:#162823;color:#e3f6ed}section{background:#29433b}#count{background:#b9f7cf;color:#142f24}}
</style><main><header>WALK LOG　/　步行笔记</header><h1>今天走了多远</h1><section>
<input id="q" type="search" placeholder="搜索" autocomplete="off">
<button id="count" onclick="this.textContent='计数 '+(++n)">计数 0</button>
<label><input id="cb" type="checkbox"> 显示路线</label>
<button id="hover" aria-expanded="false" onmouseenter="this.setAttribute('aria-expanded','true')">查看详情</button>
<button role="tab" aria-selected="false" onclick="this.setAttribute('aria-selected','true')">周末</button>
<div role="button" id="drag" onmousedown="window.dragging=true">起点</div>
<div role="button" id="drop" onmouseup="if(window.dragging)this.textContent='完成'">终点</div>
</section><footer>途经河岸、梧桐道和公园。</footer>
<div style="margin-top:480px">
<form><button>提交</button></form><button disabled>不可用</button>
<a href="https://example.invalid/">站外</a>
<img width=24 height=24 src="missing.png">
<div style="width:40px;overflow:hidden;white-space:nowrap">这一段会溢出</div>
<div style="background:#888;color:#999">低对比</div>
</div></main>
<script>let n=0;console.error('first paint token=fixture-secret');</script></html>`;
async function until(test, msg) {
  for (let n = 0; n < 80; n++) {
    if (await test()) return;
    await delay(40);
  }
  throw Error(msg);
}
function save(name, bytes) {
  const img = nativeImage.createFromBuffer(Buffer.from(bytes));
  assert.equal(img.isEmpty(), false);
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(bytes));
  }
  return img.getSize();
}
async function test() {
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'index.html'), html);
  fs.writeFileSync(
    path.join(root, 'other.html'),
    '<meta charset="utf-8"><title>第二页</title><button>另一预览</button>',
  );
  buildSync({
    stdin: {
      resolveDir: path.resolve(__dirname, '..'),
      contents:
        'export {PageView} from "./electron/pageView";export {createBrowserProbe} from "./electron/checks/browser"',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(tmp, 'probe.cjs'),
  });
  const { PageView, createBrowserProbe } = require(path.join(tmp, 'probe.cjs'));
  host = new BrowserWindow({
    width: 920,
    height: 760,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  host.showInactive();
  await host.loadURL('about:blank');
  assert.throws(() => createBrowserProbe(host.webContents));
  first = new PageView();
  second = new PageView();
  const open = (view, token, interactive = true, name = 'index.html') =>
    view.open(host, { dir: root, runId: 'run1', name, bounds, token, interactive }, async () => root);
  await open(first, 'readonly', false);
  assert.throws(() => first.probe('readonly'));
  first.close();
  const opening = open(first, 'one');
  assert.equal(first.source('one'), undefined);
  assert.throws(() => first.probe('one'));
  await opening;
  const wc = host.contentView.children[0].webContents;
  const read = (js) => wc.executeJavaScript(js);
  const original = await read('[innerWidth,innerHeight,matchMedia("(prefers-color-scheme:dark)").matches]');
  const source = first.source('one');
  assert.deepEqual(source, { dir: root, runId: 'run1' });
  source.dir = 'changed';
  assert.equal(first.source('one').dir, root);
  assert.equal(first.source('stale'), undefined);
  assert.throws(() => first.probe('stale'));
  await open(second, 'two', true, 'other.html');
  const other = host.contentView.children[1].webContents;
  assert.notEqual(wc.session, other.session);
  assert.equal(wc.session.isPersistent(), false);
  const otherSession = other.session;
  const otherProbe = second.probe('two');
  assert.equal((await otherProbe.observe()).title, '第二页');
  second.close();
  assert.equal(otherProbe.signal.aborted, true);
  await until(() => other.isDestroyed(), 'secondary destruction');
  assert.equal(otherSession.listenerCount('will-download'), 0);
  assert.equal(await otherSession.protocol.isProtocolHandled('hub-preview'), false);
  assert.ok(await wc.session.protocol.isProtocolHandled('hub-preview'));
  assert.equal(wc.debugger.isAttached(), false);
  wc.debugger.attach();
  assert.throws(() => first.probe('one'));
  assert.equal(wc.debugger.isAttached(), true);
  wc.debugger.detach();
  console.log('PASS readiness, source identity, independent static sessions and debugger ownership');
  const probe = first.probe('one');
  assert.throws(() => first.probe('one'));
  assert.ok(probe.issues().some((i) => i.kind === 'console' && i.detail.includes('first paint')));
  assert.ok(!JSON.stringify(probe.issues()).includes('fixture-secret'));
  let page = await probe.observe();
  const control = (name) => {
    const c = page.controls.find((c) => c.name === name);
    assert.ok(c, name);
    return c;
  };
  assert.ok(page.text.includes('今天走了多远'));
  assert.equal(page.sensitive, false);
  assert.ok(page.clipped > 0 && page.lowContrast > 0 && page.brokenImages > 0);
  // The original overflow is below the viewport. Only visible geometry is useful.
  assert.equal(page.layoutHints.clipped, undefined);
  await wc.executeJavaScript(`document.querySelector('header').style.cssText =
    'width:24px;overflow:hidden;white-space:nowrap'`);
  const hint = (await probe.observe()).layoutHints.clipped;
  assert.equal(hint.element, 'text');
  assert.deepEqual(Object.keys(hint).sort(), ['element', 'x', 'y']);
  await wc.executeJavaScript("document.querySelector('header').style.cssText = ''");
  page = await probe.observe();
  assert.equal(control('提交').type, 'submit');
  assert.equal(control('计数 0').type, 'button');
  assert.equal(control('搜索').role, 'searchbox');
  assert.equal(control('站外').sensitive, true);
  for (const name of ['提交', '不可用', '站外'])
    await assert.rejects(probe.perform({ type: 'click', id: control(name).id }));
  console.log('PASS semantics, initial diagnostics, overflow, contrast, broken image and unsafe controls');
  for (const [device, theme, width, height] of [
    ['phone', 'dark', 390, 844],
    ['tablet', 'light', 768, 1024],
    ['desktop', 'light', 1280, 800],
  ]) {
    await probe.viewport(device, theme);
    page = await probe.observe();
    assert.equal(page.width, width);
    assert.equal(page.height, height);
    assert.equal(await read('matchMedia("(prefers-color-scheme:dark)").matches'), theme === 'dark');
    const shot = save(device, await probe.capture());
    console.log('viewport', device, page.width, page.height, shot.width, shot.height);
    assert.deepEqual(shot, { width, height });
    const before = await read('n');
    await probe.perform({ type: 'click', id: control('计数 ' + before).id });
    assert.equal(await read('n'), before + 1);
  }
  const full = save('full', await probe.capture(true));
  assert.ok(full.height > 800);
  console.log('PASS responsive viewports, theme emulation, clip and full page PNG');
  page = await probe.observe();
  const old = control('搜索').id;
  await probe.perform({ type: 'fill', id: old, value: 'agent-hub-test' });
  page = await probe.observe();
  assert.equal(control('搜索').value, 'agent-hub-test');
  assert.equal(control('搜索').focused, true);
  await assert.rejects(probe.perform({ type: 'click', id: old }));
  await probe.perform({ type: 'fill', id: control('搜索').id, value: '' });
  assert.equal(await read('document.getElementById("q").value'), '');
  await probe.perform({ type: 'press', key: 'Tab' });
  page = await probe.observe();
  assert.equal(control('计数 3').focused, true);
  await probe.perform({ type: 'hover', id: control('查看详情').id });
  assert.equal(await read('document.getElementById("hover").getAttribute("aria-expanded")'), 'true');
  await probe.perform({ type: 'drag', id: control('起点').id, to: control('终点').id });
  assert.equal(await read('document.getElementById("drop").textContent'), '完成');
  await probe.perform({ type: 'scroll', y: 96 });
  page = await probe.observe();
  assert.equal(page.scrollTop, 96);
  await probe.perform({ type: 'scroll', y: -96 });
  assert.equal((await probe.observe()).scrollTop, 0);
  console.log('PASS search insert and clear, stale target rejection, Tab, hover, drag and scroll');
  page = await probe.observe();
  const fill = assert.rejects(probe.perform({ type: 'fill', id: control('搜索').id, value: 'overwrite' }));
  await delay(45);
  await read('document.getElementById("q").value="user-update"');
  await fill;
  assert.equal(await read('document.getElementById("q").value'), 'user-update');
  await read('document.getElementById("q").value=""');
  await read('window.lastKey="";document.addEventListener("keydown",ev=>{window.lastKey=ev.key})');
  await probe.perform({ type: 'press', key: 'Escape' });
  assert.equal(await read('window.lastKey'), 'Escape');
  console.log('PASS existing value survived concurrent edit and Escape stayed in the page');
  const pending = probe.perform({ type: 'click', id: control('计数 3').id });
  const interrupted = assert.rejects(pending);
  await delay(60);
  if (out) save('cursor', (await wc.capturePage()).toPNG());
  await probe.takeover(true);
  await interrupted;
  assert.equal(await read('n'), 3);
  await assert.rejects(probe.observe());
  await assert.rejects(probe.capture());
  await read("console.error('private manual user output')");
  await probe.takeover(false);
  assert.ok(!JSON.stringify(probe.issues()).includes('private manual user output'));
  await read(
    `document.querySelector('section').insertAdjacentHTML('afterbegin','<input type=password value="private-example">')`,
  );
  page = await probe.observe();
  assert.equal(page.sensitive, true);
  assert.ok(!JSON.stringify(page).includes('private-example'));
  await assert.rejects(probe.capture(), /敏感/);
  await assert.rejects(
    probe.perform({ type: 'fill', id: page.controls.find((c) => c.type === 'password').id, value: 'no' }),
  );
  await read("document.querySelector('input[type=password]').remove()");
  await read("document.querySelector('input').value='eyJhbGciOiJub25lIn0.eyJ0ZXN0IjoxfQ.test-signature'");
  await assert.rejects(probe.capture(), /敏感/);
  await read("document.querySelector('input').value=''");
  await probe.viewport('phone', 'dark');
  await Promise.all([probe.dispose(), probe.dispose()]);
  assert.ok(probe.signal.aborted);
  await assert.rejects(probe.observe());
  assert.equal(wc.debugger.isAttached(), false);
  await until(
    async () =>
      JSON.stringify(await read('[innerWidth,innerHeight,matchMedia("(prefers-color-scheme:dark)").matches]')) ===
      JSON.stringify(original),
    'viewport restored',
  );
  console.log('PASS takeover, interrupted click, sensitive blocking, repeated disposal and restoration');
  const active = first.probe('one');
  first.close('one');
  assert.ok(active.signal.aborted);
  await until(() => wc.isDestroyed(), 'first destruction');
  assert.equal(first.source('one'), undefined);
  server = require('node:http').createServer((req, res) => {
    if (req.url === '/fail') return res.writeHead(503).end();
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<button>Local</button>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const url = 'http://127.0.0.1:' + port + '/';
  await first.showRuntime(host, 'live', bounds, { url, port }, { dir: root });
  assert.deepEqual(first.source('live'), { dir: root });
  const live = first.probe('live');
  const client = host.contentView.children[0].webContents;
  await client.executeJavaScript('fetch("/fail").then(r=>r.status)');
  await until(() => live.issues().some((i) => i.kind === 'network' && i.detail.includes('503')), 'HTTP failure');
  await client.executeJavaScript('location.href="http://127.0.0.1:1/outside"').catch(() => {});
  await delay(80);
  assert.equal(client.getURL(), url);
  await live.dispose();
  first.close();
  console.log('PASS lifecycle cancellation, same-origin enforcement and live HTTP 503');
}
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(test)
  .catch((e) => {
    console.error(e);
    failed = true;
  })
  .finally(async () => {
    first?.close();
    second?.close();
    server?.close();
    host?.destroy();
    await delay(100);
    app.exit(failed ? 1 : 0);
  });
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
