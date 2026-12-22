import { app, Notification, safeStorage } from 'electron';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const arg = (k) => process.argv.find((a) => a.startsWith('--' + k + '='))?.slice(k.length + 3);
const file = arg('probe-log') ?? '/tmp/probe-default.log';
const t0 = Date.now();
const log = (m) => appendFileSync(file, ((Date.now() - t0) / 1000).toFixed(2) + 's ' + m + '\n');
app.whenReady().then(() => {
  log('ready electron=' + process.versions.electron + ' packaged=' + app.isPackaged + ' name=' + app.name + ' supported=' + Notification.isSupported());
  const keep = [];
  const fire = (label) => {
    const n = new Notification({ title: 'Agent Hub ' + label, body: 'probe ' + label });
    for (const e of ['show', 'click', 'close', 'failed']) n.on(e, (_ev, err) => log(label + ' event ' + e + (typeof err === 'string' ? ' ' + err : '')));
    keep.push(n);
    n.show();
    log(label + ' show() called');
  };
  fire('first');
  setTimeout(() => fire('second'), 12000);
  const vault = arg('vault');
  if (vault)
    try {
      log('vault available=' + safeStorage.isEncryptionAvailable());
      if (existsSync(vault)) log('vault decrypt=' + safeStorage.decryptString(Buffer.from(readFileSync(vault, 'utf8'), 'base64')));
      else { writeFileSync(vault, safeStorage.encryptString('secret-from-' + process.versions.electron).toString('base64')); log('vault wrote'); }
    } catch (e) { log('vault error ' + e.message); }
  setTimeout(() => { log('exit'); app.exit(0); }, 20000);
});
