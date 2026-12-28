// Standalone real Chromium test. No external CDP port or remote traffic.
const { app, BrowserWindow, protocol } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { buildSync } = require('esbuild');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inspect-')));
app.setPath('userData', temp);
app.dock?.hide();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
const root = path.join(temp, 'example');
const token = randomUUID();
const scope = { dir: root, projectKey: 'b'.repeat(64) };
const request = {
  dir: root,
  token,
  interactive: true,
  name: 'web/index.html',
  bounds: { x: 0, y: 80, width: 620, height: 480 },
};
const fixture = `console.error("first message");
console.warn("password=not-for-the-logs");
function add(value){
  const password = "local-only";
  const total = value + 1;
  document.querySelector("button").textContent = total;
  console.info("after", total, password.length);
}
document.querySelector("button").onclick = () => add(12);
function broken(){ throw Error("missing amount"); }
console.error("failed in /Users/Local Operator/Documents/do-not-export/sample.js");
console.warn("file:///home/profileName/test.txt");
`;
let view, win;
const call = (cmd) => view.inspect(scope, token, cmd);
const read = () => call({ type: 'read' });
async function until(check, label) {
  for (let i = 0; i < 130; i++) {
    const state = await read();
    if (check(state)) return state;
    await wait(30);
  }
  console.error('state', await read());
  throw Error(label);
}
async function test() {
  fs.mkdirSync(path.join(root, 'web'), { recursive: true });
  fs.writeFileSync(path.join(root, 'web/index.html'), '<button>Calculate</button><script src="calc.js"></script>');
  fs.writeFileSync(path.join(root, 'web/calc.js'), fixture);
  const file = path.join(temp, 'view.cjs');
  buildSync({
    stdin: { resolveDir: path.resolve(__dirname, '..'), contents: 'export {PageView} from "./electron/pageView"' },
    platform: 'node',
    bundle: true,
    format: 'cjs',
    external: ['electron'],
    outfile: file,
  });
  const { PageView } = require(file);
  win = new BrowserWindow({
    show: false,
    focusable: false,
    width: 700,
    height: 620,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  win.isVisible = () => true;
  await win.loadURL('about:blank');
  view = new PageView();
  const open = async (opts) => view.open(win, { ...request, ...opts }, async () => root);
  const attach = { type: 'attach', exceptions: true };
  console.log('Opening static file');
  await open({ interactive: false });
  assert.equal(await call(attach), null);
  await open({ runId: 'old' });
  assert.equal(await call(attach), null);
  await open({});
  const wc = win.contentView.children[0].webContents;
  assert.equal(await view.inspect(scope, 'old', attach), null);
  assert.equal(await view.inspect({ ...scope, dir: temp }, token, attach), null);
  assert(!wc.debugger.isAttached());
  console.log('Testing external inspection guard');
  wc.debugger.attach('1.3');
  await assert.rejects(call(attach));
  assert(wc.debugger.isAttached());
  assert.equal(await read(), null);
  assert.equal(await call({ type: 'detach' }), null);
  assert(wc.debugger.isAttached());
  wc.debugger.detach();
  await wait(75);
  console.log('Checking in-app debugging');
  await call(attach);
  assert(wc.debugger.isAttached());
  assert.throws(() => view.probe(token));
  assert.equal(await view.inspect({ ...scope, projectKey: 'a'.repeat(64) }, token, { type: 'read' }), null);
  const initial = await until((s) => s?.messages?.some((row) => row.text === 'first message'), 'console replay');
  assert(!JSON.stringify(initial).includes('not-for-the-logs'));
  const clean = await until((s) => s?.messages?.some((row) => row.text.startsWith('failed in ')), 'diagnostic');
  assert.doesNotMatch(JSON.stringify(clean), /profileName|Local Operator|do-not-export/);
  assert.equal(initial.messages.find((m) => m.text === 'first message').at.path, 'web/calc.js');
  const bp = await call({
    type: 'breakpoints',
    paths: [
      { path: 'web/calc.js', line: 6 },
      { path: 'other.js', line: 1 },
    ],
    exceptions: true,
  });
  assert.deepEqual(
    bp.breakpoints.map((p) => p.resolved),
    [true, false],
  );
  const click = wc.executeJavaScript('document.querySelector("button").click()');
  const { paused } = await until((s) => s?.paused?.locals?.length, 'pause and locals');
  assert.equal(paused.stack[0].at.path, 'web/calc.js');
  assert.equal(paused.stack[0].at.line, 6);
  assert.equal(paused.reason, 'breakpoint');
  assert(paused.locals.some((v) => v.name === 'total' && v.value === '13'));
  assert(!JSON.stringify(paused).includes('password'));
  await assert.rejects(call({ type: 'control', action: 'resume', pauseId: paused.id + 1 }));
  await call({ type: 'control', action: 'over', pauseId: paused.id });
  const stepped = await until((s) => s?.paused?.id > paused.id, 'step over');
  assert.equal(stepped.paused.stack[0].at.line, 7);
  await call({ type: 'control', action: 'resume', pauseId: stepped.paused.id });
  await click;
  assert.equal(await wc.executeJavaScript('document.querySelector("button").textContent'), '13');
  await call({ type: 'clear' });
  await wc.executeJavaScript('setTimeout(broken, 30)');
  const error = await until((s) => s?.paused?.reason === 'exception', 'exception');
  assert.equal(error.paused.stack[0].at.line, 10);
  await call({ type: 'control', action: 'resume', pauseId: error.paused.id });
  await until((s) => s?.messages?.some((m) => m.text.includes('missing amount')), 'exception output');
  const clickAgain = wc.executeJavaScript('document.querySelector("button").click()');
  await until((s) => s?.paused, 'second breakpoint');
  await call({ type: 'detach' });
  await Promise.race([
    clickAgain,
    wait(2000).then(() => {
      throw Error('paused after detach');
    }),
  ]);
  assert(!wc.debugger.isAttached());
  await call(attach);
  view.close(token);
  assert.equal(await read(), null);
  console.log(
    'Offline Electron debugging passed: initial errors, correct file, active breakpoints, step, resume, exception, stale token, detach.',
  );
}
app
  .whenReady()
  .then(test)
  .then(
    () => finish(0),
    (e) => {
      console.error(e);
      finish(1);
    },
  );
async function finish(code) {
  try {
    view?.close();
    win?.destroy();
  } finally {
    await new Promise((resolve) => setImmediate(resolve));
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    if (code) app.exit(code);
    else app.quit();
  }
}
setTimeout(() => {
  console.error('Timeout');
  finish(1);
}, 35000).unref();
