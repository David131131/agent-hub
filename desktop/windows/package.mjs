import { build, Platform, Arch } from 'electron-builder';
import { mkdirSync, mkdtempSync, readFileSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { stageNotices } from '../scripts/notices.mjs';
import { runtimeArchive } from '../scripts/node-runtime.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build on Windows x64.');
const root = resolve(import.meta.dirname, '../..');
const desktop = join(root, 'desktop');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { name, version, main, description } = read(join(desktop, 'package.json'));
if (version !== read(join(root, 'package.json')).version) throw new Error('Desktop and CLI versions differ.');
const electronVersion = read(join(desktop, 'node_modules/electron/package.json')).version;
const output = join(root, 'dist');
mkdirSync(output, { recursive: true });
const stage = mkdtempSync(join(output, '.windows-'));
try {
  // Stage only production bundles. Include only the staged PTY runtime, never the development dependency tree.
  const app = join(stage, 'app');
  mkdirSync(app);
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name, productName: 'Agent Hub', version, description, license: 'MIT', author: 'Agent Hub', main, type: 'module' }),
  );
  for (const path of ['dist', 'dist-electron/main.mjs', 'dist-electron/preload.cjs', 'dist-electron/workspace-index.cjs', 'dist-electron/pty']) {
    cpSync(join(desktop, path), join(app, path), { recursive: true });
  }
  const archive = runtimeArchive();
  const notices = join(stage,'notices');
  stageNotices(notices, archive);
  const versionFile = join(stage, 'agent-hub-version.txt');
  writeFileSync(versionFile, version, 'utf8');
  const helper = join(stage, 'AgentHubUpdate.exe');
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(
    compiler,
    [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/out:' + helper,
      '/reference:System.IO.Compression.dll',
      '/reference:System.IO.Compression.FileSystem.dll',
      join(import.meta.dirname, 'Update.cs'),
    ],
    { stdio: 'inherit' },
  );
  await build({
    projectDir: app,
    targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64),
    publish: 'never',
    config: {
      appId: 'com.agenthub.desktop',
      productName: 'Agent Hub',
      electronVersion,
      npmRebuild: false,
      // ConPTY helpers and native bindings need real, adjacent files.
      asarUnpack: ['dist-electron/pty/**', 'dist-electron/workspace-index.cjs'],
      directories: { output },
      extraResources: [
        { from: versionFile, to: 'agent-hub-version.txt' },
        { from: notices, to: 'notices' },
        { from: archive, to: 'node-runtime.zip' },
        { from: helper, to: 'AgentHubUpdate.exe' },
        { from: join(desktop, 'public/icon.png'), to: 'tray.png' },
      ],
      win: {
        icon: join(desktop, 'build/icon.png'),
        artifactName: 'Agent-Hub-${version}-win-x64.${ext}',
      },
      nsis: {
        artifactName: 'Agent-Hub-${version}-win-x64-Setup.exe',
        oneClick: false,
        allowElevation: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        deleteAppDataOnUninstall: false,
      },
    },
  });
} finally {
  rmSync(stage, { recursive: true, force: true, maxRetries: 4 });
}
