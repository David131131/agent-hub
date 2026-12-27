// From repository root: desktop/node_modules/.bin/electron desktop/test/batch914.electron.cjs
const { app, BrowserWindow, protocol } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-batch914-')));
const root = path.join(home, 'site');
fs.mkdirSync(root);
app.setPath('userData', path.join(home, 'profile'));
app.dock?.hide();
app.commandLine.appendSwitch('mute-audio');
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
app.on('window-all-closed', () => {});
let hits = 0;
const server = createServer((_, response) => { hits++; response.end('unexpected'); });
let windows = 0, muted = 0, session, stall = false;
app.on('browser-window-created', (_event, window) => {
  windows++;
  const wc = window.webContents;
  assert.equal(window.isVisible(), false);
  assert.equal(wc.session.isPersistent(), false);
  assert.notEqual(wc.session, session);
  session = wc.session;
  if (stall) wc.loadURL = () => new Promise(() => {});
  wc.on('did-start-navigation', (event) => {
    if (event.url === 'about:blank') return;
    assert.equal(wc.isAudioMuted(), true);
    muted++;
  });
});

async function main() {
  const out = path.join(home, 'batch.cjs');
  buildSync({
    entryPoints: [path.resolve(__dirname, '../electron/batch914/index.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: out,
  });
  const { checkLocalPage } = require(out);
  const put = (file, body) => fs.writeFileSync(path.join(root, file), body);
  fs.copyFileSync(path.resolve(__dirname, '../public/mascots/codex-idle.png'), path.join(root, 'icon.png'));
  const run = async (label, html, cancel = false) => {
    put('index.html', '<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>' + html);
    const controller = new AbortController(), progress = [];
    const start = performance.now();
    const checks = await checkLocalPage({
      root, signal: controller.signal,
      progress(line) {
        progress.push(line);
        if (cancel) controller.abort();
      },
    });
    assert.doesNotMatch(JSON.stringify([checks, progress]), /private-value|fixture-secret|credential|127\.0\.0\.1|hub-preview|agent-hub-batch914|unauthorized/i);
    assert.equal(BrowserWindow.getAllWindows().length, 0);
    assert.equal(session.protocol.isProtocolHandled('hub-preview'), false);
    console.log(label, Math.round(performance.now() - start), 'ms', checks.map(c => [c.name, c.state, c.detail]));
    return { checks, progress };
  };
  put('run.js', [
    'if(window.require || window.process) throw Error("unauthorized");',
    'window.addEventListener("load",()=>{if(document.images[0].naturalWidth<1) throw Error("png");});',
    'if(localStorage.length)throw Error("profile");localStorage.setItem("private-value","1");',
  ].join('\n'));
  const welcome = '<h1>Hi</h1><img src="icon.png?cache=1"><script src="run.js"></script>';
  const ready = await run('valid', welcome);
  assert.equal(ready.progress.length, 7);
  assert.deepEqual(ready.checks.map(c => c.state), ['passed','passed','passed']);
  assert.match(ready.checks[0].detail, /7 种视口/);
  put('bad.png', 'broken image');
  const faults = await run('bad', '<style>@media(prefers-color-scheme:dark) and (max-width:321px){h1{width:500px}}</style>' +
    '<h1>Hi</h1><img width="12" height="12" src="bad.png"><script>throw Error("fixture-secret")</script>');
  assert.deepEqual(faults.checks.map(c => c.state), ['failed','failed','failed']);
  assert.match(faults.checks[0].detail, /横向溢出.*320×568 深 180 像素$/);
  assert.match(faults.checks[1].detail, /图片加载失败/);
  assert.match(faults.checks[2].detail, /页面脚本错误/);

  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/private-value';
  const external = await run('blocked', '<h1>Hi</h1><img src="' + url + '"><script>fetch("' + url +
    '").catch(()=>{});window.open("' + url + '");console.error("credential=fixture-secret");</script>');
  assert.equal(hits, 0);
  assert.equal(external.checks[1].state, 'skipped');
  assert.equal(external.checks[2].state, 'skipped');

  const oscillator = '<button type="button" id="switcher">播放</button><script>' +
    'let ctx; switcher.onclick=async()=>{if(!ctx){ctx=new AudioContext();const osc=ctx.createOscillator();' +
    'osc.connect(ctx.destination);osc.start();await ctx.resume();switcher.innerText="暂停";}' +
    'else {await ctx.suspend();switcher.innerText="播放";}}</script>';
  const play = await run('audio', oscillator);
  assert.equal(play.checks.at(-1).name, '页面验收 · 播放');
  assert.equal(play.checks.at(-1).state, 'passed');
  // The page can tamper with APIs in its own world. A silent gain node
  // plus a forged analyser and a fake activity callback must not pass.
  const forged = await run('silent input', '<script>' +
    'const fake=()=>document.getElementById("switcher").innerText==="暂停"?2:1;' +
    'AnalyserNode.prototype.getFloatTimeDomainData=data=>data.fill(fake()===2?1:0);' +
    'for(const k of Object.getOwnPropertyNames(window))if(/^[0-9a-f-]{36}$/.test(k))' +
    'Reflect.defineProperty(window,k,{value:fake});</script>' +
    oscillator.replace('osc.connect(ctx.destination);',
      'const gain=ctx.createGain();gain.gain.value=0;osc.connect(gain);gain.connect(ctx.destination);'));
  assert.deepEqual(forged.checks.map(c => c.state), ['passed', 'passed', 'passed', 'skipped']);
  // Refuse to certify even a real signal if the observation hook has
  // itself been replaced and could have missed later connections.
  const changed = await run('replaced monitor', '<script>const original=AudioNode.prototype.connect;' +
    'AudioNode.prototype.connect=function(...args){return original.apply(this,args)}</script>' + oscillator);
  assert.equal(changed.checks.at(-1).state, 'skipped');
  const fake = await run('labels only', '<button type="button" onclick="this.innerText=this.innerText===\'播放\'?\'暂停\':\'播放\'">播放</button>');
  assert.equal(fake.checks.at(-1).state, 'skipped');
  const privatePage = await run('sensitive', '<input type="password"><button type="button" onclick="throw Error()">播放</button>');
  assert.equal(privatePage.checks[0].state, 'skipped');
  assert.match(privatePage.checks[0].detail, /敏感/);
  const cancelled = await run('cancel', welcome, true);
  assert.match(cancelled.checks[0].detail, /取消/);
  const timeout = AbortSignal.timeout;
  try {
    stall = true;
    AbortSignal.timeout = ms => timeout(ms === 20_000 ? 500 : ms);
    const stalled = await run('stalled navigation', welcome);
    assert.match(stalled.checks[0].detail, /超时/);
  } finally {
    stall = false;
    AbortSignal.timeout = timeout;
  }
  const recovered = await run('retry', welcome);
  assert.deepEqual(recovered.checks.map(c => c.state), ['passed','passed','passed']);
  put('package.json', '{}');
  const blocked = await run('not static', welcome);
  assert.equal(blocked.checks[0].state, 'skipped');
  assert.equal(windows - 1, muted); // The stalled window never navigated.
  assert.equal(windows, 11);
}

app.whenReady().then(main).then(() => finish(0), (error) => { console.error(error); finish(1); });
function finish(code) {
  for (const w of BrowserWindow.getAllWindows()) w.destroy();
  server.close();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  app.exit(code);
}
