import { app, safeStorage } from 'electron';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = (m) => appendFileSync(process.env.PROBE_LOG, `electron ${process.versions.electron}: ${m}\n`);
app.whenReady().then(() => {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'vault.txt');
  try {
    if (existsSync(file)) out('decrypt=' + safeStorage.decryptString(Buffer.from(readFileSync(file, 'utf8'), 'base64')));
    else {
      writeFileSync(file, safeStorage.encryptString('secret-from-' + process.versions.electron).toString('base64'));
      out('wrote available=' + safeStorage.isEncryptionAvailable());
    }
  } catch (e) {
    out('error ' + e.message);
  }
  setTimeout(() => app.quit(), 3000);
});
