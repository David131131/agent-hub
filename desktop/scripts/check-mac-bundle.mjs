// Offline. Pass a staged, mounted or installed Agent Hub.app. Do not launch it.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin' || !process.argv[2]) throw Error('Expected a macOS app bundle path');
const app = resolve(process.argv[2]);
const root = resolve(import.meta.dirname, '..');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const resources = join(app, 'Contents/Resources');
const { version } = json(join(root,'package.json'));
const checked = file => {
  const path = join(resources, file);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0, 'Missing package file ' + file);
  return path;
};
assert.equal(json(join(root,'../package.json')).version, version);
assert(lstatSync(app).isDirectory());
execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','-R=identifier "com.agenthub.desktop"',app]);
const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert','json','-o','-',join(app,'Contents/Info.plist')]));
assert.equal(info.CFBundleIdentifier,'com.agenthub.desktop');
const preview = /^1\.0\.0-(beta|rc)\.([1-9]\d{0,8})$/.exec(version);
if (preview) {
  assert.equal(info.AgentHubVersion,version);
  assert.equal(info.CFBundleShortVersionString,'1.0.0');
  assert.equal(info.CFBundleVersion,'0.' + (preview[1]==='beta'?'98':'99') + '.' + preview[2]);
} else {
  assert.match(version,/^\d+\.\d+\.\d+$/);
  assert.equal(info.AgentHubVersion,undefined);
  assert.equal(info.CFBundleVersion,version);
  assert.equal(info.CFBundleShortVersionString,version);
}
const manifest = json(checked('app/package.json'));
assert.equal(manifest.version, version);
assert.equal(manifest.license, 'MIT');
assert.equal(manifest.main, 'dist-electron/main.mjs');
for (const file of ['main.mjs','preload.cjs','workspace-index.cjs','pty/prebuilds/darwin-'+process.arch+'/pty.node',
  'pty/prebuilds/darwin-'+process.arch+'/spawn-helper']) checked('app/dist-electron/'+file);
checked('app/dist/index.html');
for (const file of ['LICENSE.txt','THIRD_PARTY_NOTICES.txt','Electron.txt','LICENSES.chromium.html','Node.txt'])
  checked('notices/'+file);
assert.equal(readFileSync(checked('notices/LICENSE.txt'),'utf8').trim(), readFileSync(join(root,'../LICENSE'),'utf8').trim());
const licenses = readFileSync(checked('notices/THIRD_PARTY_NOTICES.txt'),'utf8');
for (const name of ['react','node-pty','zod']) assert(licenses.includes('--- '+name+'@'));
const digest = createHash('sha256').update(readFileSync(checked('node-runtime.tar.gz'))).digest('hex');
assert.equal(digest, json(join(root,'node-runtime.json')).sha256[process.arch]);
const helper = join(app,'Contents/Helpers/AgentHubUpdate');
assert(lstatSync(helper).isFile() && (lstatSync(helper).mode & 0o111));
console.log('PASS',version,process.arch,'bundle, build number, CLI runtime, updater, PTY, index, notices and local signature.');
