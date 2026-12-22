import { app, Notification } from 'electron';
import { appendFileSync, existsSync, rmSync } from 'node:fs';
// Stands in for the app's own main process. The script creates files in --probe-dir to drive it.
const arg = (k) => process.argv.find((a) => a.startsWith('--' + k + '='))?.slice(k.length + 3);
const dir = arg('probe-dir') ?? '/tmp';
const name = arg('probe-name') ?? 'probe';
const t0 = Date.now();
const log = (m) => appendFileSync(dir + '/log', ((Date.now() - t0) / 1000).toFixed(2) + 's ' + m + '\n');
const keep = [];
const fire = () => {
  const label = `${name}-${keep.length + 1}`;
  const n = new Notification({ title: `Agent Hub ${label}`, body: `body of ${label}` });
  for (const e of ['show', 'click', 'close', 'failed'])
    n.on(e, (_ev, err) => log(`${label} event ${e}${typeof err === 'string' ? ' ' + err : ''}`));
  keep.push(n);
  n.show();
  log(`${label} show() called`);
};
const history = async () => {
  if (!Notification.getHistory) return log('history n/a');
  const all = await Notification.getHistory();
  log(`history count=${all.length} ${all.map((n) => n.title).join(' | ')}`);
};
app.on('window-all-closed', () => {});
app.whenReady().then(() => {
  log(`ready electron=${process.versions.electron} packaged=${app.isPackaged} name=${app.name}`);
  const actions = { fire, history, quit: () => app.exit(0) };
  setInterval(() => {
    for (const [file, act] of Object.entries(actions))
      if (existsSync(`${dir}/${file}`)) {
        rmSync(`${dir}/${file}`);
        act();
      }
  }, 100);
});
