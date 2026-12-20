import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') throw new Error('macOS is required.');
const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'dist');
const version = JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version;
if (version !== JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)
  throw new Error('CLI and desktop versions differ.');
mkdirSync(output, { recursive: true });
const stage = mkdtempSync(join(output, '.package-'));
try {
  const app = join(stage, 'Agent Hub.app');
  const archive = join(stage, 'update.zip');
  const target = join(output, 'Agent-Hub-' + version + '-mac-' + process.arch + '.zip');
  execFileSync(process.execPath, [join(import.meta.dirname, 'install-mac.mjs'), '--no-desktop'], {
    env: { ...process.env, AGENT_HUB_APP_PATH: app },
    stdio: 'inherit',
  });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, archive]);
  execFileSync('/usr/bin/unzip', ['-tq', archive]);
  renameSync(archive, target);
  console.log('Release archive:', target);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
