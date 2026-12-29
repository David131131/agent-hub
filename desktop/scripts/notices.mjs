// Only known, installed packages from the two lockfiles are inspected.
// Never run a package script or contact a registry to prepare the notices.
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const desktop = resolve(import.meta.dirname, '..');
const json = file => JSON.parse(readFileSync(file, 'utf8'));

function license(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 2_000_000) throw Error('Invalid notice file ' + file);
  const contents = readFileSync(file, 'utf8').trim();
  if (!contents || contents.includes('\0')) throw Error('Invalid notice text ' + file);
  return contents;
}

export function prepareNotices(output) {
  const entries = new Map();
  for (const root of [resolve(desktop, '..'), desktop]) {
    const lock = json(join(root, 'package-lock.json'));
    for (const [path, item] of Object.entries(lock.packages)) {
      // semver is used in the Electron bundle. Tailwind contributes CSS.
      if (!path || (item.dev && !(root === desktop && ['node_modules/semver', 'node_modules/tailwindcss'].includes(path)))) continue;
      if (!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/?)+$/.test(path) || path.includes('..')) throw Error('Invalid package path');
      const folder = join(root, path);
      const manifest = json(join(folder, 'package.json'));
      const name = path.split('node_modules/').at(-1);
      if (manifest.name !== name || manifest.version !== item.version) throw Error('Lock mismatch for ' + name);
      const files = readdirSync(folder).filter(file => /^(licen[cs]e|notice|copying)([.-][\w.-]+)?$/i.test(file)).sort();
      if (name === 'node-pty') files.push('deps/winpty/LICENSE');
      if (!files.length) throw Error('Missing license for ' + name);
      const texts = files.map(file => license(join(folder, file)));
      entries.set(name + '@' + item.version, texts.join('\n\n'));
    }
  }
  const text = Array.from(entries.keys()).sort().map(name => '--- ' + name + ' ---\n\n' + entries.get(name));
  mkdirSync(output, { recursive:true });
  writeFileSync(join(output,'LICENSE.txt'), license(resolve(desktop,'../LICENSE')) + '\n');
  writeFileSync(join(output,'THIRD_PARTY_NOTICES.txt'), text.join('\n\n') + '\n');
}

export function stageNotices(folder, verifiedNodeArchive) {
  mkdirSync(folder, { recursive:true });
  for (const name of ['LICENSE.txt','THIRD_PARTY_NOTICES.txt']) {
    writeFileSync(join(folder,name), license(join(desktop,'dist-electron',name)) + '\n');
  }
  const electron = join(desktop, 'node_modules/electron/dist');
  writeFileSync(join(folder,'Electron.txt'), license(join(electron,'LICENSE')) + '\n');
  const chromium = join(electron,'LICENSES.chromium.html');
  if (!lstatSync(chromium).isFile() || !lstatSync(chromium).size) throw Error('Missing Chromium notices');
  cpSync(chromium,join(folder,'LICENSES.chromium.html'));

  // Both official distributions include a top-level LICENSE, with third-party
  // notices. Extract its contents from the offline archive verified by runtimeArchive.
  const win = process.platform === 'win32';
  const tar = win ? join(process.env.SystemRoot,'System32','tar.exe') : '/usr/bin/tar';
  const {version} = json(join(desktop,'node-runtime.json'));
  const member = 'node-v' + version + (win ? '-win-' : '-darwin-') + process.arch + '/LICENSE';
  const node = execFileSync(tar,['-xOf', verifiedNodeArchive, member], {maxBuffer: 8 * 1024 * 1024});
  if (!node.length) throw Error('Missing Node.js license');
  writeFileSync(join(folder,'Node.txt'), node);
}
