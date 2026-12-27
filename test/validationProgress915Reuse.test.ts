import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { FileChecks, verify } from '../src/core/verification.js';
import { SiteCache, staticSite } from '../src/core/verification914/site.js';
import { ClassicScriptChecks } from '../src/core/verification915/reuse/index.js';
import { tempDir } from './helpers.js';

const temp: string[] = [];
function checkout() {
  const dir = tempDir('validation915-');
  temp.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('reuses only exact successful classic scripts from the same path and authorization', () => {
  const cache = new SiteCache();
  const page = (title: string, expr = '2') =>
    '<title>' + title + '</title><script>const a=1;</script><script>const b=' + expr + ';</script>';
  cache.inspect('index.html', 'html', page('first'));
  cache.inspect('index.html', 'html', page('second', '3'));
  expect(cache).toMatchObject({ parsed: 2, hits: 0, classic: { compiled: 3, hits: 1 } });
  cache.inspect('other.html', 'html', page('second', '3'));
  expect(cache.classic).toMatchObject({ compiled: 5, hits: 1 });

  const fresh = new SiteCache();
  fresh.inspect('index.html', 'html', page('second', '3'));
  expect(fresh.classic).toMatchObject({ compiled: 2, hits: 0 });
  cache.inspect('index.html', 'html', page('second', '3'));
  expect(cache).toMatchObject({ parsed: 3, hits: 1, classic: { compiled: 5, hits: 1 } });
});

it('recompiles each syntax failure and only accepts a valid repair of the script itself', () => {
  const cache = new SiteCache();
  const page = (expression: string) => '<script>var value = ' + expression + ';</script>';
  for (const [n, expression] of ['1', '+', '+', '2'].entries()) {
    const result = cache.inspect('index.html', 'html', page(expression));
    expect(result.failures.length).toBe(expression === '+' ? 1 : 0);
    expect(cache.classic).toMatchObject({ hits: 0, compiled: n + 1 });
  }
});

it('does not let a reused script stand in for resource access or a new document interpretation', () => {
  const dir = checkout();
  const cache = new SiteCache();
  const code = '<script>let table = [];</script>';
  const page = (title: string) => writeFileSync(join(dir, 'index.html'),
    '<p>' + title + '</p>' + code + '<script src="js/shop.js"></script><img src="cart.png">');
  const check = () => staticSite(dir, ['index.html'], cache);
  mkdirSync(join(dir, 'js'));
  writeFileSync(join(dir, 'js', 'shop.js'), 'let external=true;');
  writeFileSync(join(dir, 'cart.png'), 'image');

  page('one');
  expect(check()?.state).toBe('passed');
  page('two');
  rmSync(join(dir, 'cart.png'));
  expect(check()).toMatchObject({ state: 'failed', detail: expect.stringContaining('cart.png') });
  writeFileSync(join(dir, 'cart.png'), 'fixed');
  writeFileSync(join(dir, 'js', 'shop.js'), 'let external=;');
  page('three');
  expect(check()).toMatchObject({ state: 'failed', detail: expect.stringContaining('js/shop.js') });

  const other = checkout();
  writeFileSync(join(other, 'shop.js'), 'let unrelated=true;');
  rmSync(join(dir, 'js'), { recursive: true });
  symlinkSync(other, join(dir, 'js'), process.platform === 'win32' ? 'junction' : 'dir');
  page('four');
  expect(check()?.state).toBe('skipped');
  expect(cache.classic).toMatchObject({ compiled: 1, hits: 3 });

  writeFileSync(join(dir, 'index.html'), code + '<base href="/other/">');
  expect(check()?.state).toBe('skipped');
  expect(cache.classic.hits).toBe(4);
});

it('never executes the source or treats classic syntax as module, JSON or browser evidence', () => {
  const dir = checkout();
  const marker = join(dir, 'never-created');
  const cache = new SiteCache();
  const code = 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "no")';
  const page = (title: string) => {
    writeFileSync(join(dir, 'index.html'), title + '<script>' + code + '</script>' +
      '<script type="module">' + code + '</script><script type="application/json">invalid JS here</script>');
    return staticSite(dir, ['index.html'], cache);
  };
  for (const title of ['first', 'second']) {
    const result = page(title);
    expect(result?.state).toBe('passed');
    expect(result?.detail).toMatch(/模块脚本 1 段未解析.*未验证画面与交互/);
    expect(result?.detail).not.toContain(marker);
    expect(existsSync(marker)).toBe(false);
  }
  expect(cache.classic).toMatchObject({ hits: 1, compiled: 1 });
});

it('respects script limits even on hits and bounds successful entries per authorization', () => {
  const cache = new SiteCache();
  const report = cache.inspect('index.html', 'html', '<script>let ok=1;</script>'.repeat(129));
  expect(report.limited).toBe(true);
  expect(cache.classic).toMatchObject({ compiled: 1, hits: 127 });
  const checks = new ClassicScriptChecks();
  for (let i = 0; i < 257; i++) checks.check('index.html', 'var x=' + i);
  checks.check('index.html', 'var x=0');
  checks.check('index.html', 'var x=256');
  expect(checks).toMatchObject({ compiled: 258, hits: 1 });
});

it('rechecks each command and its consent when a page edit reuses an inline script', async () => {
  const dir = checkout();
  const log = join(dir, 'out.txt');
  const fileChecks = new FileChecks();
  const states = [];
  let approvals = 0;
  for (let i = 0; i < 3; i++) {
    writeFileSync(join(dir, 'index.html'), '<p>' + i + '</p><script>let fn=x=>x+1;</script>');
    const checks = await verify({
      dir, original: dir, fileChecks, files: ['index.html'], settings: ConfigSchema.parse({}).verification,
      progress() {}, permissions: { mode: 'ask', approve: async () => ++approvals !== 2 },
      commands: [{ name: 'check', argv: [
        process.execPath, '-e', 'require("node:fs").appendFileSync(' + JSON.stringify(log) + ', "x")',
      ] }],
    });
    states.push(checks.at(-1)?.state);
  }
  expect(fileChecks.site.classic).toMatchObject({ compiled: 1, hits: 2 });
  expect(states).toEqual(['passed', 'skipped', 'passed']);
  expect(approvals).toBe(3);
  expect(readFileSync(log, 'utf8')).toBe('xx');
});

it('distinguishes equal-length UTF-8 inputs and never conflates malformed surrogates with literal text', () => {
  const cache = new ClassicScriptChecks();
  for (const text of ['好', '坏', '\ufffd', '\ud800', '\ud800']) {
    cache.check('首页.html', 'const label="' + text + '";');
  }
  cache.check('首页.html', 'const label="好";');
  expect(cache).toMatchObject({ compiled: 5, hits: 1 });
});

it('keeps module and cancelled checks outside the successful syntax cache', () => {
  const cache = new SiteCache();
  const source = 'export const x = 1;';
  expect(cache.inspect('index.html', 'html', '<script type="module">' + source + '</script>').modules).toBe(1);
  expect(cache.inspect('index.html', 'html', '<script>' + source + '</script>').failures).toHaveLength(1);
  expect(cache.classic).toMatchObject({ compiled: 1, hits: 0 });
  const dir = checkout();
  writeFileSync(join(dir, 'index.html'), '<script>const x=1;</script>');
  expect(staticSite(dir, ['index.html'], cache)?.state).toBe('passed');
  writeFileSync(join(dir, 'index.html'), '<script>const x=1;</script><p>edit</p>');
  expect(staticSite(dir, ['index.html'], cache, AbortSignal.abort())?.state).not.toBe('passed');
  expect(cache.classic.hits).toBe(0);
});

it('reparses every changed page while compiling only changed script inputs across ten revisions', () => {
  const cache = new SiteCache();
  const unchanged = 'function privateFormatter(input) { return String(input) }';
  for (let i = 0; i < 10; i++) {
    const html = '<p>' + i + '</p><script>' + unchanged + '</script><script>var value=' + i + ';</script>';
    expect(cache.inspect('private-page.html', 'html', html)).toMatchObject({ scripts: 2, failures: [], limited: false });
  }
  expect(cache).toMatchObject({ parsed: 10, hits: 0, classic: { compiled: 11, hits: 9 } });
  expect(JSON.stringify(cache.classic)).not.toMatch(/privateFormatter|private-page/);
});
