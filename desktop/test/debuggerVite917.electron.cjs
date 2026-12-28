// Offline integration with Vite's real TypeScript transform, mapping and HMR.
const { app, BrowserWindow } = require('electron');
const { buildSync } = require('esbuild');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-edit-vite-')));
app.setPath('userData', tmp);
app.dock?.hide();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.on('window-all-closed', () => {});
const dir = path.join(tmp, 'Workspace demo');
const put = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const scope = { dir, projectKey: 'a'.repeat(64) };
const token = randomUUID();
let win, manager, view;
const cmd = (command) => view.inspect(scope, token, command);
const read = () => cmd({ type: 'read' });
async function until(fn, name) {
  const end = Date.now() + 6500;
  do {
    const result = await fn();
    if (result) return result;
    await wait(35);
  } while (Date.now() < end);
  console.error(await read());
  throw Error(name);
}
const main = (n) => `type Cost = {value:number}
const target=document.querySelector("button")!
const entry:Cost={value:${n}}

function increase(cost: Cost){
  const next = cost.value + 1
  target.textContent = String(next)
}
target.onclick=()=>increase(entry)
target.textContent='version-${n}'
if (import.meta.hot) import.meta.hot.accept()
`;
async function test() {
  const desktop = path.resolve(__dirname, '..');
  const bundle = path.join(tmp, 'service.cjs');
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents:
        'export {PageView} from "./electron/pageView";export {RuntimeManager,webProvider} from "./electron/runtime/manager"',
    },
    platform: 'node',
    bundle: true,
    format: 'cjs',
    external: ['electron'],
    outfile: bundle,
  });
  const { RuntimeManager, webProvider, PageView } = require(bundle);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  // Copy Vite's installed runtime dependencies only, including this
  // platform's optional native bindings. No package manager or symlinks.
  const queue = new Set(['vite']);
  for (const name of queue) {
    const from = path.join(desktop, 'node_modules', name);
    if (!fs.existsSync(path.join(from, 'package.json'))) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) queue.add(dep);
    fs.cpSync(from, path.join(dir, 'node_modules', name), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  }
  put('package.json', JSON.stringify({ type: 'module', scripts: { dev: 'vite' }, dependencies: { vite: '^6' } }));
  put('index.html', '<button>Loading</button><script type="module" src="/src/index.ts"></script>');
  put('src/index.ts', main(31));
  manager = new RuntimeManager({
    providers: [webProvider],
    root: async (s) => s.dir,
    permission: () => 'ask',
    confirm: async (source) => source.dir === dir,
  });
  const detected = (await manager.detect({ dir })).find((d) => d.kind === 'vite');
  assert.ok(detected && !detected.unavailable, detected?.unavailable);
  const { id } = await manager.start({ dir, kind: 'vite', fingerprint: detected.fingerprint });
  try {
    await manager.waitForWeb(id);
  } catch (e) {
    console.error(manager.status(id));
    throw e;
  }
  win = new BrowserWindow({
    show: false,
    focusable: false,
    width: 750,
    height: 640,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.isVisible = () => true;
  await win.loadURL('about:blank');
  view = new PageView();
  await view.showRuntime(win, token, { x: 0, y: 70, width: 660, height: 500 }, manager.webEndpoint(id), { dir });
  const wc = win.contentView.children[0].webContents;
  const text = () => wc.executeJavaScript('document.querySelector("button")?.textContent');
  await until(async () => (await text()) === 'version-31', 'load');
  await cmd({ type: 'attach', exceptions: true });
  const paths = [{ path: 'src/index.ts', line: 7 }];
  await cmd({ type: 'breakpoints', paths, exceptions: true });
  await until(async () => (await read()).breakpoints[0].resolved, 'original breakpoint');
  const verify = async (n) => {
    const click = wc.executeJavaScript('document.querySelector("button").click()');
    const paused = await until(async () => (await read())?.paused, 'pause ' + n);
    assert.equal(paused.stack[0].at.path, 'src/index.ts');
    assert.equal(paused.stack[0].at.line, 7);
    await cmd({ type: 'control', action: 'resume', pauseId: paused.id });
    await click;
    assert.equal(await text(), String(n + 1));
    console.log('PASS Vite TS breakpoint in revision', n);
  };
  await verify(31);
  await wc.executeJavaScript('window.beforeUpdate=123');
  put('src/index.ts', main(55));
  await until(async () => (await text()) === 'version-55', 'hot update');
  assert.equal(await wc.executeJavaScript('window.beforeUpdate'), 123);
  await until(async () => (await read()).breakpoints[0].resolved, 'updated breakpoint');
  await verify(55);
  await manager.stop(id);
  assert.equal(await read(), null);
  console.log('PASS HMR with retained window, same mapped file, debugger cleanup');
}
async function finish(code) {
  view?.close();
  await manager?.dispose();
  win?.destroy();
  // Let the window, inspector and child stdio close before Electron teardown.
  await new Promise((resolve) => setImmediate(resolve));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  if (code) app.exit(code);
  else app.quit();
}
app
  .whenReady()
  .then(test)
  .then(
    () => finish(0),
    (error) => {
      console.error(error);
      return finish(1);
    },
  );
setTimeout(() => {
  console.error('timeout');
  void finish(1);
}, 60000).unref();
