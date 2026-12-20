const { app, BrowserWindow } = require('electron');
const { readFileSync, realpathSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const mode = readFileSync('mode.txt', 'utf8').trim();
const home = realpathSync(process.env.HOME);
const profile = realpathSync(app.getPath('userData'));
const checks = {
  profile: dirname(profile) === home && realpathSync(app.getPath('sessionData')) === profile,
  project: realpathSync(app.getAppPath()) === realpathSync(process.cwd()),
  private: !process.send && !process.channel && !Object.keys(process.env)
    .some(key => /^(?:AGENT_HUB_|NODE_CHANNEL_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE|FAKE_PARENT_ONLY)/.test(key)),
};
console.log('isolation ' + JSON.stringify(checks));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<title>Offline</title>');
  writeFileSync(join(profile, 'test-state'), 'temporary');
  console.log('window ' + win.getTitle());
  console.error('stderr fixture');
  if (mode === 'crash') {
    win.webContents.once('render-process-gone', (_, details) => {
      console.error('fixture renderer gone ' + details.reason);
      app.exit(23);
    });
    win.webContents.forcefullyCrashRenderer();
  } else if (mode === 'exit') {
    app.exit(0);
  }
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
