// From the repository root: desktop/node_modules/.bin/electron desktop/test/starter919.electron.cjs [output]
const { app, BrowserWindow, protocol } = require('electron');
const { buildSync } = require('esbuild');
const { strict: assert } = require('node:assert');
const { randomUUID } = require('node:crypto');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');

const lab = realpathSync(mkdtempSync(join(tmpdir(), 'hub-starter919-')));
app.setPath('userData', lab);
app.dock?.hide();
protocol.registerSchemesAsPrivileged([
  { scheme: 'hub-preview', privileges: { standard: true, secure: true, corsEnabled: true } },
]);
const output = process.argv[2] && resolve(process.argv[2]);
if (output) mkdirSync(output, { recursive: true });
const bundle = join(lab, 'example.cjs');
buildSync({
  stdin: {
    contents: "export { PageView } from './pageView'; export { createStarter } from './starter/index';",
    resolveDir: resolve(__dirname, '../electron'),
  },
  outfile: bundle, bundle: true, platform: 'node', external: ['electron', 'node-pty'],
});
const { PageView, createStarter } = require(bundle);
const view = new PageView();
const timeout = setTimeout(() => { console.error('Timed out'); app.exit(1); }, 45000);
app.on('quit', () => {
  clearTimeout(timeout);
  rmSync(lab, { recursive: true, force: true });
});

app.whenReady().then(async () => {
  const host = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, width: 1200, height: 820,
    webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true },
  });
  const checkHidden = () => {
    assert(!host.isVisible());
    assert(!host.isFocused());
  };
  for (const lang of ['en', 'zh']) {
    const { dir } = await createStarter(lab, lang, false);
    for (const interactive of [false, true]) {
      const token = randomUUID();
      const bounds = { x: 0, y: 50, width: 960, height: 540 };
      await view.open(host, { token, dir, bounds, name: 'index.html', interactive }, async () => dir);
      checkHidden();
      const wc = host.contentView.children[0].webContents;
      assert.equal(wc.getTitle(), lang === 'en' ? 'Focus Garden' : '专注花园');
      assert.equal(wc.getLastWebPreferences().javascript, interactive);
      assert.equal(wc.getLastWebPreferences().nodeIntegration, false);
      wc.setBackgroundThrottling(false);
      const run = source => wc.executeJavaScript(source);
      for (const [width, height] of [[960, 540], [680, 480], [390, 720], [320, 600]]) {
        view.resize(token, { ...bounds, width, height });
        await wait(85);
        const image = await view.capture(token);
        assert(image.byteLength > 6000);
        if (output && width !== 320) {
          writeFileSync(join(output, lang + '-' + width + (interactive ? '-live' : '-static') + '.png'), image);
        }
        if (interactive) {
          assert(await run('document.documentElement.scrollWidth <= innerWidth'));
          if (width > 660) assert(await run('document.documentElement.scrollHeight <= innerHeight'));
        }
      }
      if (interactive) {
        const check = await run(`(async () => {
          const get = selector => document.querySelector(selector);
          const click = selector => get(selector).click();
          const time = () => get('[role=timer]').textContent;
          // Advance a controlled wall clock to make delays and host sleep irrelevant.
          let now = Date.now();
          Date.now = () => now;
          const times = [time()];
          click('[data-minutes="5"]');
          times.push(time());
          click('#toggle');
          now += 1250;
          click('#toggle');
          times.push(time());
          now += 10000;
          click('#toggle');
          now += 300000;
          for (let i = 0; i < 20 && time() !== '00:00'; i++)
            await new Promise(done => setTimeout(done, 100));
          times.push(time());
          click('#reset');
          times.push(time());
          click('[data-minutes="25"]');
          times.push(time());
          const counts = [get('#count').textContent];
          click('li input');
          counts.push(get('#count').textContent);
          get('#task').value = '<b>sample</b>';
          get('form').requestSubmit();
          counts.push(get('#count').textContent);
          const literal = get('li:last-child span').textContent === '<b>sample</b>' && !get('li b');
          click('li button');
          counts.push(get('#count').textContent);
          get('#task').value = '  ';
          get('form').requestSubmit();
          counts.push(get('#count').textContent);
          get('#task').value = 'W'.repeat(60);
          get('form').requestSubmit();
          return { times, counts, literal, noOverflow: document.documentElement.scrollWidth <= innerWidth };
        })()`);
        assert.deepEqual(check.times, ['25:00', '05:00', '04:59', '00:00', '05:00', '25:00']);
        assert.deepEqual(check.counts, ['0 / 3', '1 / 3', '1 / 4', '0 / 3', '0 / 3']);
        assert(check.literal && check.noOverflow);
      }
      checkHidden();
      view.close(token);
      assert.equal(host.contentView.children.length, 0);
    }
    console.log('PASS', lang, 'isolated static + interactive preview, countdown and plan at 4 widths');
  }
  host.destroy();
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
