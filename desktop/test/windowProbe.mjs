// node desktop/test/windowProbe.mjs — offline, only fresh disposable Electron projects.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { buildSync } from 'esbuild';

const temp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'hub-window-test-')));
const desktop = resolve(import.meta.dirname, '..');
const file = join(temp, 'runtime.mjs');
const homes = [];
const signal = new AbortController().signal;
let runtime;
const main = `
const { app, BrowserWindow }=require("electron"),fs=require("node:fs");
if(process.send || process.env.AGENT_HUB_HOME || process.argv.some(arg=>arg.startsWith("--remote-debugging"))) process.exit(22);
app.on("window-all-closed",()=>{});
const windows=new Set();
function create(){
  const w=new BrowserWindow({title:'Identical',show:false,width:540,height:410});
  const wc=w.webContents;
  for(const name of ['executeJavaScriptInIsolatedWorld','capturePage']){
    const actual=wc[name].bind(wc);
    wc[name]=async(...args)=>{
      if(name==='capturePage' && fs.existsSync('empty-first-frame')){
        fs.unlinkSync('empty-first-frame');
        return require("electron").nativeImage.createEmpty();
      }
      const slow='slow-'+name;
      if(!fs.existsSync(slow))return actual(...args);
      fs.unlinkSync(slow);
      fs.writeFileSync('queued','1');
      await new Promise(resolve=>setTimeout(resolve,320));
      const result=await actual(...args);
      fs.writeFileSync('settled','1');
      return result;
    };
  }
  windows.add(w);w.once("closed",()=>windows.delete(w));
  w.showInactive();w.loadFile("screen.html");
  return w;
}
app.whenReady().then(()=>{
  const mode=fs.readFileSync("mode","utf8");
  let w=mode==='headless'?null:create();
  console.log('spawned',process.pid);
  setInterval(async()=>{
    if(!fs.existsSync('do'))return;
    const action=fs.readFileSync('do','utf8');
    if(!action)return;
    fs.unlinkSync('do');
    if(action==='replace'){w.destroy();w=create()}
    if(action==='close')app.quit();
    if(action==='hidden')await w.webContents.executeJavaScript("document.body.innerHTML = '<h2>页面</h2><span hidden>不可见</span>'");
    if(action==='unused')await w.webContents.executeJavaScript("document.body.innerHTML = '<h2>搜索测试</h2><input type=search><p>固定内容</p>'");
    if(action==='prefilled')await w.webContents.executeJavaScript("document.querySelector('input').value = 'private fixture'");
    if(action==='dangerous')await w.webContents.executeJavaScript("document.body.innerHTML = '<button role=tab aria-selected=false aria-label=删除>明细</button>'");
    if(action==='credential')await w.webContents.executeJavaScript("document.body.innerHTML = '<h2>用户</h2><input type=search name=user_password>'");
    if(action==='duplicate')await w.webContents.executeJavaScript("document.body.innerHTML = '<button role=tab aria-selected=false>明细</button>'.repeat(2)");
    if(action==='dialog')await w.webContents.executeJavaScript("document.body.innerHTML = '<div role=dialog>继续</div>'");
    if(action==='background')await w.webContents.executeJavaScript("document.body.style.backgroundImage='url(data:image/png;base64,AA)'");
    if(action==='sensitive')await w.webContents.executeJavaScript("document.body.innerHTML='<input type=password>'");
    if(action==='log') console.log('temporary-user-data');
    if(action==='reload')await w.loadFile('screen.html');
    if(action==='blank')await w.webContents.executeJavaScript("document.body.replaceChildren()");
    if(action==='second')global.extra=create();
    if(action==='one')global.extra.destroy();
    if(action==='outside')await w.loadFile('../outside.html');
    if(action==='crash')process.exit(23);
    fs.writeFileSync('done',action);
  },50);
});
`;
const html = `<!doctype html><meta charset="utf-8"><title>Identical</title>
<h1>记账工具</h1><button role="tab" aria-selected="false" onclick="this.setAttribute('aria-selected','true');msg.textContent='切换完成'">账单</button>
<details><summary>更多</summary>明细</details>
<input type=search oninput="setTimeout(()=>msg.textContent=this.value+'记录',160)">
<p id="msg">未切换</p>
<div style="height:1500px">列表</div>`;
function setup(name) {
  const root = join(temp, name);
  fs.mkdirSync(root);
  fs.writeFileSync(join(root, 'main.cjs'), main);
  fs.writeFileSync(join(root, 'screen.html'), html);
  fs.writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'identical', main: 'main.cjs', devDependencies: { electron: '*' } }),
  );
  fs.cpSync(join(desktop, 'node_modules/electron'), join(root, 'node_modules/electron'), {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  return root;
}
async function until(id, ok) {
  for (let i = 0; i < 300; i++) {
    const status = runtime.status(id);
    if (ok(status)) return status;
    if (['failed', 'exited', 'stopped'].includes(status.phase)) break;
    await wait(50);
  }
  throw Error('unexpected state ' + JSON.stringify(runtime.status(id)));
}
async function change(root, action) {
  const done = join(root, 'done');
  fs.rmSync(done, { force: true });
  fs.writeFileSync(join(root, 'do'), action);
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(done) && fs.readFileSync(done, 'utf8') === action) return;
    await wait(40);
  }
  throw Error('fixture failed ' + action);
}
async function start(dir, mode = 'window', desktop = true) {
  fs.writeFileSync(join(dir, 'mode'), mode);
  const [det] = await runtime.detect({ dir });
  assert.equal(det.unavailable, undefined);
  const { id } = await runtime.start({ dir, kind: 'electron', fingerprint: det.fingerprint, desktop });
  assert.throws(() => runtime.windowProbe(id));
  const running = await until(id, (s) => s.phase === 'running');
  if (desktop) assert.equal(running.window, 'waiting');
  if (mode === 'window' && desktop) await until(id, (s) => s.window === 'ready');
  return id;
}
try {
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents:
        'export {RuntimeManager} from "./electron/runtime/manager";export {electronProvider} from "./electron/runtime/electron/index";',
    },
    bundle: true,
    platform: 'node',
    target: 'node20',
    external: ['electron'],
    format: 'esm',
    outfile: file,
    banner: {
      js: 'import {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);',
    },
  });
  const { RuntimeManager, electronProvider } = await import(pathToFileURL(file).href);
  runtime = new RuntimeManager({
    providers: [electronProvider],
    root: async (s) => s.dir,
    permission: () => 'ask',
    confirm: async (req, _det, plan) => {
      assert.equal(plan.args.includes('--require'), req.desktop);
      homes.push(dirname(plan.args[0].split('=')[1]));
      return true;
    },
  });
  const a = setup('first app'),
    b = setup('second app');
  fs.writeFileSync(join(temp, 'outside.html'), html);
  const [id, other] = await Promise.all([start(a), start(b)]);
  const p = runtime.windowProbe(id),
    q = runtime.windowProbe(other);
  assert.equal(p, runtime.windowProbe(id));
  const check = async (step, state = 'passed', verify = false, probe = p) => {
    const result = await probe.check(step, verify, signal);
    assert.equal(result.state, state, JSON.stringify({ step, result }));
  };
  await check({ action: 'window' });
  const tab = { action: 'tab', target: '账单', expected: '切换完成' };
  await check(tab, 'unsupported', true);
  for (const method of ['executeJavaScriptInIsolatedWorld', 'capturePage']) {
    for (const mark of ['queued', 'settled']) fs.rmSync(join(a, mark), { force: true });
    fs.writeFileSync(join(a, 'slow-' + method), '1');
    const pending = method === 'capturePage' ? p.capture(signal) : p.check(tab, false, signal);
    const cancelled = assert.rejects(pending);
    await until(id, () => fs.existsSync(join(a, 'queued')));
    await p.takeover(true);
    await cancelled;
    assert.ok(fs.existsSync(join(a, 'settled')), 'takeover acknowledged with ' + method + ' still queued');
    await assert.rejects(() => p.check(tab, false, signal));
    await p.takeover(false);
  }
  console.log('PASS takeover drained renderer and capture');
  await check(tab);
  await check(tab, 'passed', true);
  await check({ action: 'assert', expected: '未切换' }, 'passed', false, q);
  await check({ action: 'expand', target: '更多', expected: '明细' });
  await check({ action: 'search', expected: '测试记录' });
  await check({ action: 'search', expected: '测试记录' }, 'passed', true);
  fs.writeFileSync(join(a, 'empty-first-frame'), '1');
  const png = await p.capture(signal);
  assert.ok(!fs.existsSync(join(a, 'empty-first-frame')));
  assert.equal(Buffer.from(png.subarray(1, 4)).toString(), 'PNG');
  console.log('PASS same-title isolation, tab, expand, search, verify only and PNG after empty frame', png.length);
  await p.takeover(true);
  await assert.rejects(() => p.check(tab, false, signal));
  await assert.rejects(() => p.capture(signal));
  await change(a, 'log');
  await p.takeover(false);
  assert.ok(!runtime.status(id).logs.join('').includes('temporary-user-data'));
  await check(tab, 'unsupported', true);
  await check({ ...tab, expected: '测试记录' }, 'passed', true);
  await check({ action: 'scroll' });
  await check({ action: 'scroll' }, 'passed', true);
  await change(a, 'sensitive');
  await check({ action: 'window' }, 'manual');
  await assert.rejects(() => p.capture(signal));
  console.log('PASS takeover, log mute, resume, scroll, sensitive page');
  await change(a, 'replace');
  await until(id, (s) => s.window === 'manual');
  assert.ok(p.signal.aborted);
  assert.throws(() => runtime.windowProbe(id));
  await runtime.stop(id);
  const empty = await start(a, 'headless');
  const checkOther = (step, state = 'passed', only = false) => check(step, state, only, q);
  await change(b, 'second');
  await until(other, (s) => s.window === 'manual');
  assert.throws(() => runtime.windowProbe(other));
  await assert.rejects(() => q.capture(signal));
  await change(b, 'one');
  await until(other, (s) => s.window === 'ready');
  assert.equal(q, runtime.windowProbe(other));
  await change(b, 'blank');
  await checkOther({ action: 'window' }, 'failed');
  await change(b, 'hidden');
  await checkOther({ action: 'assert', expected: '不可见' }, 'failed');
  await change(b, 'unused');
  await checkOther({ action: 'search', expected: '固定内容' }, 'unsupported');
  await checkOther({ action: 'search', expected: '没有更新' }, 'failed');
  await change(b, 'prefilled');
  await checkOther({ action: 'search', expected: '固定内容' }, 'manual');
  await assert.rejects(() => q.capture(signal));
  await change(b, 'duplicate');
  await checkOther({ action: 'tab', target: '明细' }, 'unsupported');
  for (const mode of ['dialog', 'dangerous', 'credential']) {
    await change(b, mode);
    await checkOther({ action: 'window' }, 'manual');
    await assert.rejects(() => q.capture(signal));
  }
  await change(b, 'reload');
  await until(other, (s) => s.window === 'ready');
  await change(b, 'background');
  await assert.rejects(() => q.capture(signal));
  await change(b, 'outside');
  await until(other, (s) => s.window === 'manual');
  await assert.rejects(() => q.check({ action: 'window' }, false, signal));
  fs.writeFileSync(join(b, 'do'), 'crash');
  const failure = await until(other, (s) => s.phase === 'failed');
  assert.equal(failure.exitCode, 23);
  assert.ok(q.signal.aborted);
  await runtime.stop(other);
  console.log(
    'PASS blank, ambiguous controls, private content, unchanged search, multiple windows, outside page and crash',
  );
  const standard = await start(b, 'window', false);
  await until(standard, (s) => s.logs.some((line) => line.includes('spawned')));
  assert.equal(runtime.status(standard).window, undefined);
  assert.throws(() => runtime.windowProbe(standard));
  fs.writeFileSync(join(b, 'do'), 'close');
  await until(standard, (s) => s.phase === 'exited');
  await until(empty, (s) => s.window === 'manual');
  assert.throws(() => runtime.windowProbe(empty));
  await runtime.stop(empty);
  const restarted = await start(a);
  assert.notEqual(runtime.windowProbe(restarted), p);
  await assert.rejects(() => p.capture(signal));
  await check({ action: 'window' }, 'passed', false, runtime.windowProbe(restarted));
  fs.writeFileSync(join(a, 'do'), 'close');
  await until(restarted, (s) => s.phase === 'exited');
  console.log('PASS no window, ordinary trial, restart, old probe rejection and clean exit');
} finally {
  await runtime?.dispose();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  assert.ok(homes.every((home) => !fs.existsSync(home)));
}
