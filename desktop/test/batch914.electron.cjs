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
let windows = 0, muted = 0, session, stall = false, missed = 0, samples = 0;
app.on('browser-window-created', (_event, window) => {
  windows++;
  const wc = window.webContents;
  assert.equal(window.isVisible(), false);
  assert.equal(wc.session.isPersistent(), false);
  assert.notEqual(wc.session, session);
  session = wc.session;
  const evaluate = wc.executeJavaScriptInIsolatedWorld.bind(wc);
  wc.executeJavaScriptInIsolatedWorld = (id, scripts, ...args) => {
    if (id===17414 && scripts[0].code.includes('document.images')) {
      samples++;
      // A late frame on a cold hidden window can return no sample.
      if (missed > 0) { missed--; return Promise.resolve(undefined); }
    }
    return evaluate(id, scripts, ...args);
  };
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
    const start = performance.now(), before = windows;
    const checks = await checkLocalPage({
      root, signal: controller.signal,
      progress(line) {
        progress.push(line);
        if (cancel) controller.abort();
      },
    });
    assert.doesNotMatch(JSON.stringify([checks, progress]), /private-value|fixture-secret|credential|127\.0\.0\.1|hub-preview|agent-hub-batch914|unauthorized/i);
    assert.equal(windows - before, label === 'not static' ? 0 : 1, label);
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
  samples=0; missed=1;
  const slow = await run('delayed first paint', welcome);
  assert.deepEqual(slow.checks.map(c=>c.state),['passed','passed','passed']);
  assert.equal(samples,15);
  samples=0; missed=2;
  const missing = await run('one missing viewport',welcome);
  assert.equal(missing.checks[0].state,'skipped');
  assert.match(missing.checks[0].detail,/13\/14/);
  assert.equal(samples,15);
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
  const fade = await run('audio fade out', oscillator.replace('await ctx.suspend();',
    'setTimeout(()=>ctx.suspend(),450);'));
  assert.equal(fade.checks.at(-1).state, 'passed');
  const still = await run('audio still playing', oscillator.replace('await ctx.suspend();',''));
  assert.equal(still.checks.at(-1).state, 'skipped');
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
  const station = async (label, html, state) => {
    const { checks } = await run(label, html);
    assert.equal(checks.at(-1).name, '页面验收 · 频道');
    assert.equal(checks.at(-1).state, state);
    assert.notEqual(checks[2].state, 'failed'); // No forbidden clicks.
    assert.doesNotMatch(JSON.stringify(checks), /河畔|山谷|曲目 A|曲目 B/);
    assert.equal(hits, 0);
  };
  const tabs = '<div role="tablist" aria-label="频道">' +
    '<button type="button" role="tab" aria-selected="true">河畔</button>' +
    '<button type="button" role="tab" aria-selected="false">山谷</button></div>' +
    '<h2 id="activeName">当前频道：河畔</h2><script>' +
    'for(const b of document.querySelectorAll("button")) b.onclick=()=>{' +
    'for(const t of document.querySelectorAll("button")) t.setAttribute("aria-selected",String(t===b));' +
    'activeName.innerText="当前频道："+b.innerText;}</script>';
  await station('tabs', tabs, 'passed');
  const tuning = tabs.replace('<h2 id="activeName">当前频道：河畔</h2>',
    '<output><span>FM</span> <span id="dial">90.6</span> <span>MHz</span></output>')
    .replace('activeName.innerText="当前频道："+b.innerText;', 'dial.innerText=b.innerText==="山谷"?"98.7":"90.6";');
  await station('visible FM dial', tuning, 'passed');
  await station('static dial', tuning.replace('98.7','90.6'), 'skipped');
  await station('drift on restore', tuning.replace(':"90.6"', ':"91.2"'), 'skipped');
  await station('hidden frequency', tuning.replace('id="dial"', 'id="dial" style="opacity:0"'), 'skipped');
  await station('wrong unit', tuning.replace('MHz', 'km/h'), 'skipped');
  await station('ambiguous frequency', tuning.replace('<output>', '<output>FM 96.8 MHz</output><output>'), 'skipped');
  await station('unrelated numeric text', tuning.replace('<span>FM</span>', '').replace('<span>MHz</span>', ''), 'skipped');
  await station('unchanged visible name', tuning.replace('<output>', '<h2>当前频道：河畔</h2><output>'), 'skipped');
  await station('unsafe new station on hover', tuning.replace('b.onclick=()=>{', 'b.onclick=()=>{throw Error("unsafe");') +
    '<script>document.querySelectorAll("button")[1].onmouseenter=()=>document.body.append("开通会员")</script>', 'skipped');
  await station('channel buttons', tabs.replace('role="tablist" aria-label="频道"','')
    .replaceAll('role="tab"', '').replaceAll('aria-selected','aria-pressed')
    .replaceAll('河畔','曲目 A').replaceAll('山谷','曲目 B'), 'passed');
  await station('station radio', '<fieldset aria-label="电台"><label><input type="radio" name="pick" checked>河畔</label>' +
    '<label><input type="radio" name="pick">山谷</label></fieldset><div id="current">河畔</div>' +
    '<script>document.onchange=e=>current.innerText=e.target.labels[0].innerText</script>', 'passed');
  await station('forged flags and unrelated text', tabs.replace('activeName.innerText="当前频道："+b.innerText;',
    'document.title=b.innerText;document.body.append("tick");'), 'skipped');
  await station('hidden result', tabs.replace('activeName.innerText=', 'activeName.hidden=true;activeName.innerText='), 'skipped');
  await station('unrestorable selection', tabs.replace('b.onclick=()=>{','b.onclick=()=>{if(b.innerText==="河畔")return;'), 'skipped');
  const forbidden = tabs.replace('b.onclick=()=>{', 'b.onclick=()=>{throw Error("unauthorized");');
  await station('paywall on hover', forbidden +
    '<script>document.querySelectorAll("button")[1].onmouseenter=()=>document.body.append("开通会员")</script>', 'skipped');
  for (const [kind, markup] of [
    ['form', '<form></form>'], ['download', '<a download href="icon.png">图片</a>'],
    ['paid', '<p>会员付费</p>'], ['upload', '<input type="file" hidden>'],
  ]) await station(kind, forbidden + markup, 'skipped');
  const noChannel = await run('ordinary tabs', forbidden.replace('aria-label="频道"', 'aria-label="工具"')
    .replaceAll('当前频道：', '') + '<p>频道与曲目功能说明</p>');
  assert.deepEqual(noChannel.checks.map(c => c.state), ['passed','passed','passed']);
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
}

app.whenReady().then(main).then(() => finish(0), (error) => { console.error(error); finish(1); });
function finish(code) {
  for (const w of BrowserWindow.getAllWindows()) w.destroy();
  server.close();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  app.exit(code);
}
