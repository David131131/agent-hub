import { runtimeArchive } from './node-runtime.mjs';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') {
  console.error('install-mac.mjs currently supports macOS only.');
  process.exit(1);
}

const root = resolve(import.meta.dirname, '..');
const electronApp = join(root, 'node_modules/electron/dist/Electron.app');
// npm no longer downloads Electron.app during installation. This exits early if it is already present.
execFileSync(process.execPath, [join(root, 'node_modules/electron/install.js')], { stdio: 'inherit' });
const distRenderer = join(root, 'dist');
const distElectron = join(root, 'dist-electron');
const iconIcns = join(root, 'build/icon.icns');
const iconPng = join(root, 'build/icon.png');

for (const [label, path] of [
  ['Electron.app', electronApp],
  ['renderer build (dist/)', distRenderer],
  ['electron build (dist-electron/)', distElectron],
  ['icon.icns', iconIcns],
  ['icon.png', iconPng],
]) {
  if (!existsSync(path)) {
    console.error(`Missing ${label} at ${path}. Run "npm run build" first.`);
    process.exit(1);
  }
}

const nodeArchive = runtimeArchive();

// Compile before touching any existing installation. End users need no developer tools.
const updateHelper = join(root, 'dist-electron/AgentHubUpdate');
execFileSync(
  '/usr/bin/xcrun',
  [
    'clang',
    '-fobjc-arc',
    '-O2',
    '-mmacosx-version-min=11.0',
    '-arch',
    process.arch === 'arm64' ? 'arm64' : 'x86_64',
    '-framework',
    'AppKit',
    join(root, 'scripts/update-mac.m'),
    '-o',
    updateHelper,
  ],
  { stdio: 'inherit' },
);

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const appName = 'Agent Hub';
const targetApp = process.env.AGENT_HUB_APP_PATH ?? `/Applications/${appName}.app`;
const desktopLink = join(homedir(), 'Desktop', `${appName}.app`);
const resourcesDir = join(targetApp, 'Contents/Resources');
const appDir = join(resourcesDir, 'app');
const infoPlist = join(targetApp, 'Contents/Info.plist');

const plistSet = (key, type, value) => {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, infoPlist], { stdio: 'ignore' });
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} ${value}`, infoPlist]);
  }
};

console.log(`[install-mac] Installing ${appName}.app -> ${targetApp}`);
rmSync(targetApp, { recursive: true, force: true });
// Use ditto so macOS framework symlinks and permissions remain intact.
execFileSync('/usr/bin/ditto', [electronApp, targetApp]);

// Replace Electron default icon with Agent Hub .icns
rmSync(join(resourcesDir, 'electron.icns'), { force: true });
rmSync(join(resourcesDir, 'default_app.asar'), { force: true });
cpSync(iconIcns, join(resourcesDir, 'icon.icns'));
cpSync(nodeArchive, join(resourcesDir, 'node-runtime.tar.gz'), { dereference: true });

// Copy compiled app into Contents/Resources/app/
mkdirSync(appDir, { recursive: true });
writeFileSync(
  join(appDir, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name,
      productName: appName,
      version: pkg.version,
      description: pkg.description,
      type: 'module',
      main: 'dist-electron/main.mjs',
    },
    null,
    2,
  ) + '\n',
);
cpSync(distRenderer, join(appDir, 'dist'), { recursive: true });
cpSync(distElectron, join(appDir, 'dist-electron'), {
  recursive: true,
  filter: (source) => source !== updateHelper && !source.endsWith('.map'),
});
mkdirSync(join(appDir, 'build'), { recursive: true });
cpSync(iconPng, join(appDir, 'build/icon.png'));

// Update bundle metadata so Finder, Dock, Spotlight and Activity Monitor display "Agent Hub"
// The stock "Electron" executable name makes Electron report a development build.
renameSync(join(targetApp, 'Contents/MacOS/Electron'), join(targetApp, 'Contents/MacOS', appName));
plistSet('CFBundleExecutable', 'string', appName);
plistSet('CFBundleName', 'string', appName);
plistSet('CFBundleDisplayName', 'string', appName);
plistSet('CFBundleIdentifier', 'string', 'com.agenthub.desktop');
plistSet('CFBundleVersion', 'string', pkg.version);
plistSet('CFBundleShortVersionString', 'string', pkg.version);
plistSet('CFBundleIconFile', 'string', 'icon.icns');
plistSet('NSAppleEventsUsageDescription', 'string', '仅在你点击安装或登录时打开终端执行所选命令。');
plistSet('LSApplicationCategoryType', 'string', 'public.app-category.developer-tools');

const helpers = join(targetApp, 'Contents/Helpers');
mkdirSync(helpers, { recursive: true });
cpSync(updateHelper, join(helpers, 'AgentHubUpdate'));

// Ad-hoc sign so Apple Silicon macOS runs the modified bundle cleanly
console.log('[install-mac] Signing bundle (ad-hoc)...');
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', targetApp], { stdio: 'inherit' });

// Refresh LaunchServices icon/metadata cache
const lsregister =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
if (!process.env.AGENT_HUB_APP_PATH && existsSync(lsregister)) {
  try {
    execFileSync(lsregister, ['-f', targetApp], { stdio: 'ignore' });
  } catch {
    // Non-fatal
  }
}

// Create Desktop shortcut unless explicitly skipped
if (!process.argv.includes('--no-desktop')) {
  console.log(`[install-mac] Creating Desktop shortcut -> ${desktopLink}`);
  rmSync(desktopLink, { recursive: true, force: true });
  symlinkSync(targetApp, desktopLink);
}

console.log(`[install-mac] Built ${targetApp}`);
