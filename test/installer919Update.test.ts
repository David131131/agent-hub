import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Exercise the real macOS swaps, directory checks and cleanup. Replace only the call
// to LaunchServices so no desktop windows or application processes can be opened.
const driver = `
#define main unusedUpdateMain
#include "update-mac.m"
#undef main
static NSString *mode, *staged;
static void substitute(NSString *path) {
    if (rename(path.fileSystemRepresentation, [path stringByAppendingString:@".retained"].fileSystemRepresentation)
        || mkdir(path.fileSystemRepresentation, 0700)) abort();
}
static LaunchResult respond(NSString *path, BOOL recovery) {
    puts(recovery ? "previous" : "new");
    if (recovery) return [mode isEqual:@"bothFailed"] ? LaunchFailed : LaunchStarted;
    if ([mode isEqual:@"lateReplacement"]) substitute(staged);
    if ([mode isEqual:@"unknown"]) return LaunchUnknown;
    if ([mode isEqual:@"failed"] || [mode isEqual:@"bothFailed"]) return LaunchFailed;
    return LaunchStarted;
}
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 2;
        NSString *app = @(argv[1]), *folder = @(argv[2]);
        staged = [folder stringByAppendingPathComponent:@"Agent Hub.app"];
        mode = @(argv[3]);
        struct stat installed, pending, directory;
        if (lstat(app.fileSystemRepresentation, &installed) || lstat(staged.fileSystemRepresentation, &pending)
            || lstat(folder.fileSystemRepresentation, &directory)) return 2;
        if ([mode isEqual:@"changed"]) substitute(app);
        NSString *version = [mode hasPrefix:@"beta"] ? @"1.0.0-beta.2" :
            [mode isEqual:@"rc"] ? @"1.0.0-rc.1" : @"2.0.0";
        return applyUpdate(app, folder, version, installed, pending, directory, respond);
    }
}
`;

describe.runIf(process.platform === 'darwin' && spawnSync('/usr/bin/xcode-select', ['-p']).status === 0)(
  'macOS updater recovery', () => {
    let base: string;
    beforeAll(() => {
      base = mkdtempSync(join(tmpdir(), 'Agent Hub 恢复 '));
      execFileSync('/usr/bin/xcrun', [
        'clang', '-fobjc-arc', '-framework', 'AppKit', '-I', join(process.cwd(), 'desktop/scripts'),
        '-x', 'objective-c', '-', '-o', join(base, 'simulate'),
      ], { input: driver, env: { HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin' } });
    }, 60_000);
    afterAll(() => { if (base) rmSync(base, { recursive: true, force: true }); });

    it.each([
      ['success', 0, 'new', 'new', 'absent'],
      ['beta', 0, 'new', 'new', 'absent'],
      ['rc', 0, 'new', 'new', 'absent'],
      ['betaWrongOrdinal', 1, 'previous', 'previous', 'new'],
      ['betaNoMarker', 1, 'previous', 'previous', 'new'],
      ['betaWrongBuild', 1, 'previous', 'previous', 'new'],
      ['failed', 0, 'new previous', 'previous', 'absent'],
      ['unknown', 1, 'new', 'new', 'previous'],
      ['bothFailed', 1, 'new previous', 'previous', 'new'],
      ['changed', 1, '', 'unrelated', 'new'],
      ['lateReplacement', 1, 'new', 'new', 'unrelated'],
      ['wrongVersion', 1, 'previous', 'previous', 'new'],
    ] as const)('handles %s', (mode, code, attempts, expectedLive, expectedPending) => {
      const root = join(base, mode);
      const live = join(root, 'Agent Hub.app');
      const folder = join(root, '.agent-hub-update-test');
      const staged = join(folder, 'Agent Hub.app');
      for (const path of [live, staged]) {
        mkdirSync(join(path, 'Contents'), { recursive: true });
        writeFileSync(join(path, 'version'), path === live ? 'previous' : 'new');
        if (path === staged && (mode.startsWith('beta') || mode === 'rc')) {
          const build = mode === 'rc' ? '0.99.1' : mode === 'betaWrongBuild' ? '0.99.2' : '0.98.2';
          const suffix = mode === 'rc' ? 'rc.1' : mode === 'betaWrongOrdinal' ? 'beta.1' : 'beta.2';
          const extra = mode === 'betaNoMarker' ? '' : 'AgentHubVersion = "1.0.0-' + suffix + '";';
          writeFileSync(join(path, 'Contents/Info.plist'),
            '{ CFBundleIdentifier = "com.agenthub.desktop"; CFBundleShortVersionString = "1.0.0"; CFBundleVersion = "' + build + '"; ' + extra + ' }');
          continue;
        }
        const version = path === staged && mode !== 'wrongVersion' ? '2.0.0' : '1.0.0';
        writeFileSync(join(path, 'Contents/Info.plist'),
          '{ CFBundleIdentifier = "com.agenthub.desktop"; CFBundleShortVersionString = "' + version + '"; CFBundleVersion = "' + version + '"; }');
      }
      const result = spawnSync(join(base, 'simulate'), [live, folder, mode], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(code);
      expect(result.stdout.trim().split('\n').join(' ')).toBe(attempts);
      const version = (path: string) => !existsSync(path) ? 'absent' : !existsSync(join(path, 'version'))
        ? 'unrelated' : readFileSync(join(path, 'version'), 'utf8');
      expect(version(live)).toBe(expectedLive);
      expect(version(staged)).toBe(expectedPending);
      if (mode === 'changed') expect(version(live + '.retained')).toBe('previous');
      if (mode === 'lateReplacement') expect(version(staged + '.retained')).toBe('previous');
      if (code === 0) expect(existsSync(folder)).toBe(false);
    });
  },
);
