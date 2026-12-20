import { canonicalPath, invalidWindowsName } from '../src/core/windowsPaths.js';
import { describe, expect, it } from 'vitest';
import { join, win32 } from 'node:path';
import { realpath } from 'node:fs/promises';
import { changes, snapshot, verify } from '../src/core/verification.js';
import { ConfigSchema } from '../src/core/config.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { powerShellQuote, windowsCommand } from '../src/core/commands.js';
import { runCommand } from '../src/core/exec.js';
import { prepareNode } from '../desktop/electron/nodeRuntime.js';
import { parseRelease, releases } from '../desktop/electron/release.js';
import { assertPreviewName, bounded } from '../desktop/electron/preview.js';
import { tempDir } from './helpers.js';

it('rejects Windows devices, trailing dots and streams in relative project paths', () => {
  for (const path of ['C:/notes', 'README:private', 'dir/AUX.txt', 'COM1', 'name.', 'folder /text']) {
    expect(invalidWindowsName(path)).toBe(true);
  }
  expect(invalidWindowsName('中文 目录/NUL-report.txt')).toBe(false);
});

it('verifies and previews a nested project with installed dependencies and non-ASCII paths', async () => {
  const dir = canonicalPath(tempDir('项目 空格 '));
  expect(dir).toBe(await realpath(dir));
  mkdirSync(join(dir, 'node_modules'));
  const dep = join(dir, 'node_modules', 'dependency.js');
  writeFileSync(dep, 'module.exports = 42;');
  writeFileSync(join(dir, 'package.json'), '{}');
  const before = snapshot(dir);
  mkdirSync(join(dir, '子目录'));
  writeFileSync(join(dir, '子目录', 'hello.txt'), '你好');
  expect(changes(dir, before)).toEqual(['子目录/hello.txt']);
  expect((await bounded(dir, '子目录/hello.txt', 100)).bytes.toString()).toBe('你好');
  const checks = await verify({
    dir,
    original: dir,
    commands: [{ name: 'dependencies', argv: ['node', '-e', "process.exit(require('dependency') === 42 ? 0 : 1)"] }],
    settings: { ...ConfigSchema.parse({}).verification, enabled: true },
    progress: () => {},
  });
  expect(checks[0]).toMatchObject({ state: 'passed' });
  expect(existsSync(dep)).toBe(true);
});

const bin = 'C:\\Users\\小明\\Agent Hub\\tools';
const cmd = (file: string) => win32.join(bin, file);
it('runs npm and Codex via Node instead of quoting prompts for a shell', () => {
  const files = new Set(
    [
      'node.exe',
      'npm.cmd',
      'node_modules/npm/bin/npm-cli.js',
      'codex.cmd',
      'node_modules/@openai/codex/bin/codex.js',
    ].map(cmd),
  );
  const args = ['exec', 'a & b | 中文 " %PATH% > 1'];
  expect(windowsCommand('codex', args, '.;"' + bin + '"', (p) => files.has(p))).toEqual({
    cmd: cmd('node.exe'),
    args: [cmd('node_modules/@openai/codex/bin/codex.js'), ...args],
  });
  expect(windowsCommand('npm.cmd', ['test'], bin, (p) => files.has(p)).args[0]).toBe(
    cmd('node_modules/npm/bin/npm-cli.js'),
  );
  expect(() => windowsCommand('bad.cmd', args, bin, () => true)).toThrow();
  expect(() => windowsCommand('git', [], '.;relative', () => true)).toThrow();
});
it('keeps literal PowerShell arguments and rejects multiline commands', () => {
  expect(powerShellQuote("O'Brien & $X")).toBe("'O''Brien & $X'");
  expect(() => powerShellQuote('a\nb')).toThrow();
});
it('does not confuse Windows and macOS release archives', () => {
  const name = 'Agent-Hub-0.4.0-win-x64.zip';
  const asset = {
    name,
    digest: 'sha256:' + 'a'.repeat(64),
    size: 100,
    state: 'uploaded',
    browser_download_url: releases + '/download/v0.4.0/' + name,
  };
  const release = { tag_name: 'v0.4.0', draft: false, prerelease: false, assets: [asset] };
  expect(parseRelease(release, 'x64', 'win32').asset?.url).toBe(asset.browser_download_url);
  expect(parseRelease(release, 'arm64', 'win32').asset).toBeUndefined();
  expect(parseRelease(release, 'x64', 'darwin').asset).toBeUndefined();
});
describe.runIf(process.platform === 'win32')('Windows integration', () => {
  it('boots a private Node and npm with an empty system PATH', async () => {
    const archive = join(process.cwd(), 'desktop/dist-runtime/node-v24.24.0-win-x64.zip');
    const runtime = await prepareNode({ userData: tempDir('用户 空格-'), path: '', arch: 'x64', archive });
    expect(runtime.info.source).toBe('managed');
    const r = await runCommand('npm', ['--version'], { env: { ...process.env, PATH: runtime.path } });
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  }, 120000);
  it('delivers long Unicode prompts over stdin with literal arguments', async () => {
    const cwd = tempDir('有空格 & symbols ');
    const input = '输入'.repeat(50000);
    const r = await runCommand('node', ['-e', 'process.stdin.pipe(process.stdout)'], { cwd, input });
    expect(r.stdout).toBe(input);
    for (const path of ['a.txt:stream', 'D:/file', 'con.txt', 'dir/aux.txt', 'dir/file.'])
      expect(() => assertPreviewName(path)).toThrow();
  });
  it('stops the nested worker on cancellation', async () => {
    const cwd = tempDir();
    const controller = new AbortController();
    const result = runCommand(
      'node',
      [
        '-e',
        "const sub=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);require('node:fs').writeFileSync('pid',String(sub.pid));",
      ],
      { cwd, signal: controller.signal, timeoutMs: 12000 },
    );
    const file = join(cwd, 'pid');
    for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    expect((await result).aborted).toBe(true);
    const pid = Number(readFileSync(file, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  }, 20000);
});
