// From the repository root, with desktop dependencies installed:
// desktop/node_modules/.bin/electron desktop/test/electronRuntime.electron.cjs
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('original-fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { buildSync } = require('esbuild');

const tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'hub-electron-runtime-')));
const root = join(tmp, 'offline example');
const desktop = resolve(__dirname, '..');
const hostHome = join(tmp, 'host');
fs.mkdirSync(hostHome);
app.setPath('userData', hostHome);
app.dock?.hide();
process.env.AGENT_HUB_HOME = hostHome;
process.env.FAKE_PARENT_ONLY = 'fixture';
app.commandLine.appendSwitch('disable-background-networking');

async function smoke() {
  fs.cpSync(join(desktop, '../test/fixtures/electron-runtime'), root, { recursive: true });
  fs.cpSync(join(desktop, 'node_modules/electron'), join(root, 'node_modules/electron'), {
    recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
  });
  const bundle = join(tmp, 'runtime.mjs');
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents: 'export { RuntimeManager } from "./electron/runtime/manager";' +
        'export { electronProvider } from "./electron/runtime/electron/index";',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, external: ['electron'],
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require=__createRequire(import.meta.url);' },
  });
  const { RuntimeManager, electronProvider } = await import(pathToFileURL(bundle).href);
  const profiles = new Set();
  let decision = 'deny';
  const manager = new RuntimeManager({
    providers: [electronProvider], root: async () => root, permission: () => 'ask',
    confirm: async (_target, detection, plan) => {
      assert.equal(plan.ready, 'process');
      assert.equal(detection.web, false);
      assert.equal(plan.cwd, root);
      const profile = plan.args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
      assert.equal(profiles.has(profile), false);
      assert.notEqual(profile, hostHome);
      profiles.add(profile);
      if (decision === 'change') fs.appendFileSync(join(root, 'main.cjs'), '\n// changed while confirming\n');
      return decision !== 'deny';
    },
  });
  const wait = async (id, ready) => {
    for (let i = 0; i < 600; i++) {
      const status = manager.status(id);
      if (ready(status)) return status;
      if (['failed', 'exited', 'stopped'].includes(status.phase)) throw Error(JSON.stringify(status));
      await delay(30);
    }
    throw Error('Timed out ' + JSON.stringify(manager.status(id)));
  };
  async function start(mode) {
    fs.writeFileSync(join(root, 'mode.txt'), mode);
    const [detected] = await manager.detect({ dir: root });
    assert.equal(detected?.kind, 'electron');
    assert.equal(detected.unavailable, undefined);
    const { id } = await manager.start({ dir: root, kind: 'electron', fingerprint: detected.fingerprint });
    assert.throws(() => manager.webEndpoint(id));
    return id;
  }
  function checkOutput(result) {
    assert.equal(result.web, false);
    assert.ok(result.logs.includes('isolation {"profile":true,"project":true,"private":true}'), JSON.stringify(result));
    assert.ok(result.logs.includes('window Offline'));
    assert.ok(result.logs.includes('stderr fixture'));
  }
  try {
    const denied = await start('exit');
    const cancelled = await wait(denied, s => s.phase === 'failed');
    assert.match(cancelled.error, /已取消/);
    assert.equal(cancelled.startedAt, undefined);
    decision = 'change';
    const stale = await wait(await start('exit'), s => s.phase === 'failed');
    assert.match(stale.error, /变化/);
    assert.equal(stale.startedAt, undefined);

    decision = 'allow';
    const held = await start('hold');
    const running = await wait(held, s => s.phase === 'running' && s.logs.includes('stderr fixture'));
    checkOutput(running);
    assert.ok(fs.existsSync(join([...profiles].at(-1), 'test-state')));
    await manager.stop(held);
    assert.equal(manager.status(held).phase, 'stopped');

    const normal = await start('exit');
    const done = await wait(normal, s => s.phase === 'exited');
    checkOutput(done);
    assert.equal(done.exitCode, 0);

    const crash = await start('crash');
    const failed = await wait(crash, s => s.phase === 'failed');
    checkOutput(failed);
    assert.equal(failed.exitCode, 23);
    assert.ok(failed.logs.some(line => line.includes('fixture renderer gone')));
    assert.match(failed.error, /23/);
    await manager.stopProject(root);
    assert.equal(profiles.size, 5);
    for (const profile of profiles) assert.ok(!fs.existsSync(dirname(profile)));
    assert.equal(app.getPath('userData'), hostHome);
    console.log('Electron runtime passed: denied, changed entry, stopped, exited, renderer crash, logs, isolated profiles and cleanup');
  } finally {
    await manager.stopProject(root);
    manager.dispose();
  }
}

app.whenReady().then(smoke).then(
  () => app.exit(0),
  (error) => { console.error(error); app.exit(1); },
);
app.once('quit', () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
