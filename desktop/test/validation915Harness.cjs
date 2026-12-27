const { app, BrowserWindow, protocol } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');

module.exports = function test(main) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-915-')));
  app.setPath('userData', path.join(home, 'profile'));
  app.dock?.hide();
  app.commandLine.appendSwitch('mute-audio');
  protocol.registerSchemesAsPrivileged([{ scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } }]);
  app.on('window-all-closed', () => {});
  const sessions = new Set();
  let count = 0;
  app.on('browser-window-created', (_event, win) => {
    const wc = win.webContents;
    assert(!win.isVisible() && !wc.session.isPersistent() && !sessions.has(wc.session));
    sessions.add(wc.session);
    wc.on('did-start-navigation', e => {
      if (e.url !== 'about:blank') {
        count++;
        assert(wc.isAudioMuted() && e.url.startsWith('hub-preview://'));
      }
    });
  });
  async function testRun() {
    const out = path.join(home, 'test.cjs');
    buildSync({ entryPoints: [path.resolve(__dirname, '../electron/batch914/index.ts')],
      bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: out });
    const { checkLocalPage } = require(out);
    const run = async (root, opts = {}) => {
      assert(root.startsWith(home + path.sep));
      count = 0;
      const t = performance.now();
      const checks = await checkLocalPage({root, signal: new AbortController().signal, ...opts});
      assert(!BrowserWindow.getAllWindows().length);
      for (const ses of sessions) assert(!ses.protocol.isProtocolHandled('hub-preview'));
      assert.doesNotMatch(JSON.stringify(checks), /credential|secret|private|127\.0\.0\.1|hub-preview|agent-hub-915/i);
      console.log(Math.round(performance.now() - t), 'ms', count, 'navigation(s)', checks.map(c => [c.name, c.state]));
      return { checks, count };
    };
    await main({ run, home });
  }
  function finish(code) {
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    app.exit(code);
  }
  app.whenReady().then(testRun).then(() => finish(0), error => { console.error(error); finish(1); });
};
