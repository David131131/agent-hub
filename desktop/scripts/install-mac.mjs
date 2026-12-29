import { stageNotices } from './notices.mjs';
import { runtimeArchive } from './node-runtime.mjs';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const electronApp = join(root, 'node_modules/electron/dist/Electron.app');
const distRenderer = join(root, 'dist');
const distElectron = join(root, 'dist-electron');
const iconIcns = join(root, 'build/icon.icns');
const iconPng = join(root, 'build/icon.png');
const appName = 'Agent Hub';

function compile(source, output) {
  execFileSync('/usr/bin/xcrun', [
    'clang', '-fobjc-arc', '-O2', '-mmacosx-version-min=11.0',
    '-arch', process.arch === 'arm64' ? 'arm64' : 'x86_64',
    '-framework', 'AppKit', join(root, 'scripts', source), '-o', output,
  ], { stdio: 'inherit' });
}

function verify(app) {
  execFileSync('/usr/bin/codesign', [
    '--verify', '--deep', '--strict', '-R=identifier "com.agenthub.desktop"', app,
  ]);
}

function identity(path) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info) return '';
  if (!info.isDirectory()) throw new Error('The destination is a file or link. 目标已被文件或链接占用。');
  return `${info.dev}-${info.ino}`;
}

function assemble(app, nodeArchive) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const resources = join(app, 'Contents/Resources');
  const appDir = join(resources, 'app');
  const infoPlist = join(app, 'Contents/Info.plist');
  const plistSet = (key, value) => {
    try {
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, infoPlist], { stdio: 'ignore' });
    } catch {
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, infoPlist]);
    }
  };

  // Preserve framework symlinks. Stage only runtime files, never local build tools.
  execFileSync('/usr/bin/ditto', [electronApp, app]);
  rmSync(join(resources, 'electron.icns'), { force: true });
  rmSync(join(resources, 'default_app.asar'), { force: true });
  cpSync(iconIcns, join(resources, 'icon.icns'));
  cpSync(nodeArchive, join(resources, 'node-runtime.tar.gz'), { dereference: true });
  stageNotices(join(resources,'notices'), nodeArchive);
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({
    name: pkg.name, productName: appName, version: pkg.version, description: pkg.description,
    type: 'module', license: 'MIT', main: 'dist-electron/main.mjs',
  }, null, 2) + '\n');
  cpSync(distRenderer, join(appDir, 'dist'), { recursive: true });
  for (const file of ['main.mjs', 'preload.cjs', 'workspace-index.cjs', 'pty']) {
    cpSync(join(distElectron, file), join(appDir, 'dist-electron', file), { recursive: true });
  }
  mkdirSync(join(appDir, 'build'), { recursive: true });
  cpSync(iconPng, join(appDir, 'build/icon.png'));

  renameSync(join(app, 'Contents/MacOS/Electron'), join(app, 'Contents/MacOS', appName));
  plistSet('CFBundleExecutable', appName);
  plistSet('CFBundleName', appName);
  plistSet('CFBundleDisplayName', appName);
  plistSet('CFBundleIdentifier', 'com.agenthub.desktop');
  // macOS uses numeric versions. Keep 0.9.x < 1.0 beta < 1.0 RC < stable
  // without changing stable bundle checks or the SemVer seen by Electron.
  const preview = /^1\.0\.0-(beta|rc)\.([1-9]\d*)$/.exec(pkg.version);
  if (preview) {
    plistSet('CFBundleShortVersionString', '1.0.0');
    plistSet('CFBundleVersion', `0.${preview[1] === 'beta' ? 98 : 99}.${preview[2]}`);
    plistSet('AgentHubVersion', pkg.version);
  } else {
    plistSet('CFBundleVersion', pkg.version);
    plistSet('CFBundleShortVersionString', pkg.version);
  }
  plistSet('CFBundleIconFile', 'icon.icns');
  plistSet('NSAppleEventsUsageDescription', '仅在你点击安装或登录时打开终端执行所选命令。');
  plistSet('LSApplicationCategoryType', 'public.app-category.developer-tools');

  const helpers = join(app, 'Contents/Helpers');
  mkdirSync(helpers, { recursive: true });
  compile('update-mac.m', join(helpers, 'AgentHubUpdate'));
  console.log('[install-mac] Signing and verifying bundle (ad-hoc)...');
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  verify(app);
}

function publish(destination) {
  const old = identity(destination);
  if (old) {
    try { verify(destination); }
    catch {
      throw new Error('Cannot verify this existing app. Move it aside and retry. 无法确认原应用，请先移至其他位置再重试。');
    }
  }

  const archive = runtimeArchive();
  // Keep the existing installation launchable until the final, same-volume exchange.
  const stage = mkdtempSync(join(dirname(destination), '.agent-hub-install-'));
  const stageId = identity(stage);
  const candidate = join(stage, 'Agent Hub.app');
  const installer = join(stage, 'installer');
  let prepared;
  try {
    mkdirSync(candidate);
    prepared = identity(candidate);
    compile('installer-mac.m', installer);
    assemble(candidate, archive);
    if (identity(stage) !== stageId || identity(candidate) !== prepared)
      throw new Error('Staged application changed. 待安装应用已变化。');
    execFileSync(installer, [candidate, destination, old], { stdio: 'inherit' });
  } finally {
    // Never delete a different bundle if the target changed at the exchange boundary.
    try {
      if (identity(stage) !== stageId) throw new Error('Unexpected staging folder');
      const leftover = identity(candidate);
      if (leftover && leftover !== prepared && leftover !== old) throw new Error('Unexpected bundle');
      rmSync(stage, { recursive: true, force: true });
    } catch {
      console.warn('[install-mac] Check the retained folder. 请检查保留的目录。', stage);
    }
  }
}

function register(destination) {
  const lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
  try { execFileSync(lsregister, ['-f', destination], { stdio: 'ignore' }); }
  catch { /* Finder refresh is optional. */ }

  if (process.argv.includes('--no-desktop')) return;
  const link = join(homedir(), 'Desktop', 'Agent Hub.app');
  try {
    symlinkSync(destination, link);
  } catch {
    try { if (resolve(dirname(link), readlinkSync(link)) === destination) return; }
    catch { /* Never replace another desktop item. */ }
    console.warn('[install-mac] Desktop unchanged. Open Agent Hub in Applications. 桌面未更改，请从「应用程序」打开。');
  }
}

function install() {
  if (process.platform !== 'darwin') throw new Error('Build on macOS. 请在 macOS 上构建。');
  const custom = process.env.AGENT_HUB_APP_PATH;
  const target = resolve(custom ?? '/Applications/Agent Hub.app');
  if (!basename(target).endsWith('.app')) throw new Error('Choose a .app destination. 请指定 .app 目标路径。');
  const native = join(distElectron, 'pty/prebuilds/darwin-' + process.arch);
  const binary = existsSync(join(native, 'pty.node')) ? native : join(distElectron, 'pty/build/Release');
  for (const path of [
    electronApp, join(distRenderer, 'index.html'), join(distElectron, 'main.mjs'), join(distElectron, 'preload.cjs'),
    join(distElectron, 'workspace-index.cjs'), join(distElectron, 'pty/lib/index.js'), join(distElectron, 'pty/package.json'),
    join(binary, 'pty.node'),
    join(binary, 'spawn-helper'), iconIcns, iconPng,
  ]) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (path === electronApp ? !info?.isDirectory() : !info?.isFile() || !info.size)
      throw new Error(`Missing or invalid ${path}. Run "npm run build" first. 请先完成桌面端构建。`);
  }

  mkdirSync(dirname(target), { recursive: true });
  const destination = join(realpathSync(dirname(target)), basename(target));
  publish(destination);
  if (custom === undefined) register(destination);
  console.log('[install-mac] Built', destination);
}

try { install(); }
catch (error) {
  console.error('[install-mac]', error.message);
  console.error('Check write access and free space, then retry. 请检查安装目录权限和磁盘剩余空间后重试。');
  process.exitCode = 1;
}
