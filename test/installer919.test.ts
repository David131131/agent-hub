import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Compile a tiny, never launched app. No network, user application, desktop or real Electron install is needed.
describe.runIf(process.platform === 'darwin' && spawnSync('/usr/bin/xcode-select', ['-p']).status === 0)(
  'local macOS installer', () => {
    let base: string, app: string, electron: string;
    function build(version: string, target: string, custom = false) {
      writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'agent-hub-desktop', version }));
      return spawnSync(process.execPath, [join(base, 'scripts/install-mac.mjs'), ...(custom ? [] : ['--no-desktop'])], {
        cwd: base,
        env: {
          HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin', AGENT_HUB_APP_PATH: target, AGENT_HUB_NODE_ARCHIVE: join(base, 'node.tar.gz'),
        },
        encoding: 'utf8', timeout: 40_000,
      });
    }
    function assertVersion(expected: string) {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
      expect(JSON.parse(readFileSync(join(app, 'Contents/Resources/app/package.json'), 'utf8')).version).toBe(expected);
      expect(readdirSync(join(app, '..')).filter((path) => path.startsWith('.agent-hub-install-'))).toEqual([]);
    }
    beforeAll(() => {
      base = mkdtempSync(join(tmpdir(), 'Agent Hub 测试 '));
      electron = join(base, 'node_modules/electron/dist/Electron.app/Contents');
      cpSync(join(process.cwd(), 'desktop/scripts'), join(base, 'scripts'), { recursive: true });
      const nodeRoot = 'node-v0.0.1-darwin-' + process.arch;
      mkdirSync(join(base, nodeRoot));
      writeFileSync(join(base,nodeRoot,'LICENSE'), 'Node license fixture');
      execFileSync('/usr/bin/tar',['-czf',join(base,'node.tar.gz'),'-C',base,nodeRoot]);
      const archive = readFileSync(join(base, 'node.tar.gz'));
      writeFileSync(join(base, 'node-runtime.json'), JSON.stringify({
        version: '0.0.1', sha256: { [process.arch]: createHash('sha256').update(archive).digest('hex') },
      }));
      const native = 'dist-electron/pty/prebuilds/darwin-' + process.arch;
      for (const dir of ['dist', 'dist-electron/pty/lib', native, 'build', 'Desktop/Agent Hub.app'])
        mkdirSync(join(base, dir), { recursive: true });
      for (const file of ['dist/index.html', 'dist-electron/main.mjs', 'dist-electron/preload.cjs',
        'dist-electron/workspace-index.cjs', 'dist-electron/pty/lib/index.js', 'dist-electron/pty/package.json',
        native + '/pty.node', native + '/spawn-helper', 'build/icon.png', 'build/icon.icns', 'Desktop/Agent Hub.app/keep'])
        writeFileSync(join(base, file), 'fixture', { mode: 0o755 });
      mkdirSync(join(electron, 'MacOS'), { recursive: true });
      mkdirSync(join(electron, 'Resources'));
      for (const path of ['node_modules/electron/dist/LICENSE','node_modules/electron/dist/LICENSES.chromium.html',
        'dist-electron/LICENSE.txt','dist-electron/THIRD_PARTY_NOTICES.txt'])
        writeFileSync(join(base,path),'offline notice fixture');
      writeFileSync(join(electron, 'Info.plist'), '{CFBundlePackageType = APPL;}');
      execFileSync('/usr/bin/xcrun', ['clang', '-x', 'c', '-', '-o', join(electron, 'MacOS/Electron')], {
        input: 'int main(void) {return 0;}', env: { HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin' },
      });
      const first = build('1.0.0', join(base, 'Seed.app'));
      expect(first.status, first.stderr).toBe(0);
    }, 60_000);
    beforeEach(() => {
      const dir = mkdtempSync(join(base, 'target-'));
      app = join(dir, 'Agent Hub.app');
      cpSync(join(base, 'Seed.app'), app, { recursive: true });
    });
    afterAll(() => { if (base) rmSync(base, { recursive: true, force: true }); });

    it('installs and upgrades a signed bundle under a Unicode path with spaces', () => {
      assertVersion('1.0.0');
      const next = build('1.0.1', app, true);
      expect(next.status, next.stderr).toBe(0);
      assertVersion('1.0.1');
      expect(readFileSync(join(base, 'Desktop/Agent Hub.app/keep'), 'utf8')).toBe('fixture');
      expect(readFileSync(join(app, 'Contents/Resources/notices/Node.txt'),'utf8')).toBe('Node license fixture');
    });
    it('keeps the beta label without confusing it with a stable macOS update', () => {
      const read = () => JSON.parse(execFileSync('/usr/bin/plutil', [
        '-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist'),
      ], { encoding: 'utf8' }));
      const beta = build('1.0.0-beta.1', app);
      expect(beta.status, beta.stderr).toBe(0);
      assertVersion('1.0.0-beta.1');
      expect(read()).toMatchObject({
        CFBundleShortVersionString: '1.0.0', CFBundleVersion: '0.98.1', AgentHubVersion: '1.0.0-beta.1',
      });
      const stable = build('1.0.0', app);
      expect(stable.status, stable.stderr).toBe(0);
      assertVersion('1.0.0');
      expect(read()).toMatchObject({CFBundleShortVersionString: '1.0.0', CFBundleVersion: '1.0.0'});
      expect(read().AgentHubVersion).toBeUndefined();
    }, 60_000);
    it('retains the previous version when assembling or signing the next one fails', () => {
      const binary = join(electron, 'MacOS/Electron');
      renameSync(binary, binary + '.missing');
      try {
        const result = build('1.0.2', app);
        expect(result.status).not.toBe(0);
        assertVersion('1.0.0');
      } finally { renameSync(binary + '.missing', binary); }
    });
    it('refuses to replace an app if the package omits third-party notices', () => {
      const file = join(base,'dist-electron/THIRD_PARTY_NOTICES.txt');
      renameSync(file,file+'.missing');
      try {
        const result = build('1.0.2',app);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('THIRD_PARTY_NOTICES');
        assertVersion('1.0.0');
      } finally { renameSync(file+'.missing',file); }
    });
    it('rejects an incomplete desktop build without touching an installed app', () => {
      const worker = join(base, 'dist-electron/workspace-index.cjs');
      renameSync(worker, worker + '.missing');
      try {
        const result = build('1.0.2', app);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('workspace-index.cjs');
        assertVersion('1.0.0');
      } finally { renameSync(worker + '.missing', worker); }
    });
    it('never replaces a directory or link that happens to have an app name', () => {
      const folder = join(base, 'Other.app');
      const alias = join(base, 'Alias.app');
      mkdirSync(folder);
      writeFileSync(join(folder, 'keep'), 'original');
      symlinkSync(folder, alias);
      for (const path of [folder, alias]) {
        expect(build('1.0.2', path).status).not.toBe(0);
        expect(readFileSync(join(folder, 'keep'), 'utf8')).toBe('original');
        expect(lstatSync(alias).isSymbolicLink()).toBe(true);
      }
      expect(existsSync(join(folder, 'Contents'))).toBe(false);
    });
  },
);
