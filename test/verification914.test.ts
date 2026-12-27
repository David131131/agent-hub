import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { FileChecks, taskCheck, verify, verificationFeedback, type Check } from '../src/core/verification.js';
import { tempDir } from './helpers.js';

const settings = ConfigSchema.parse({}).verification;
const png = readFileSync('desktop/public/mascots/codex-idle.png');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(cache = new FileChecks()) {
  const dir = tempDir();
  dirs.push(dir);
  function put(file: string, text: string | Buffer) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const run = (files: string[] = [], baseline: Check[] = []) =>
    verify({ dir, original: dir, files, baseline, commands: [], progress() {}, settings, fileChecks: cache });
  return { dir, put, cache, run };
}

it('reports script syntax, missing styles, pages and nested image paths together without running any code', async () => {
  const { put, run, dir } = fixture();
  const target = join(dir, 'side-effect');
  put('index.html', '<script src="bad.js"></script><script src=app.js></script><script>const bad=;</script>' +
    '<link href="css/screen.css"><link href="gone.css"><a href="/intro.html#start">intro</a>');
  put('css/screen.css', 'body {background:url("../img/not-here.png?v=secret")}');
  put('bad.js', 'const missing = ; /* private log */');
  put('app.js', 'require("node:fs").writeFileSync(' + JSON.stringify(target) + ', "bad")');
  const checks = await run(['index.html', 'bad.js']);
  const report = checks.find(c => c.name === '静态入口与本地资源')!;
  expect(report.state).toBe('failed');
  for (const issue of ['bad.js JavaScript', 'index.html JavaScript', 'img/not-here.png', 'gone.css', 'intro.html'])
    expect(report.detail).toContain(issue);
  expect(report.detail).not.toMatch(/secret|private log|side-effect/);
  expect(existsSync(target)).toBe(false);
  expect(verificationFeedback(checks)).toContain('img/not-here.png');
});

it('reuses pure parsing but revalidates an unchanged entry, nested CSS imports, and real encoded image paths', async () => {
  const { put, run, cache, dir } = fixture();
  put('index.html', '<a href="pages/cart.html">Cart</a><link href=css/theme.css><script src="/app.js"></script>');
  put('pages/cart.html', '<img src="../img/真%20图.png?rev=1#cart"><a href="/index.html">Back</a>');
  put('css/theme.css', '@import "./nested/card.css";');
  put('css/nested/card.css', '@import url(../theme.css); div{background:url(../../img/真%20图.png)}');
  put('app.js', 'let count = 0;');
  put('img/真 图.png', png);
  expect((await run())[1].state).toBe('passed');
  expect(cache.site.parsed).toBe(5);
  expect((await run(['other.txt']))[1].state).toBe('passed');
  expect(cache.site.hits).toBe(5);
  rmSync(join(dir, 'img/真 图.png'));
  expect((await run(['img/真 图.png']))[1]).toMatchObject({ state: 'failed', detail: expect.stringContaining('真 图.png') });
  put('img/真 图.png', png);
  put('app.js', 'let count = ; ;');
  expect((await run())[1].state).toBe('failed');
  expect(cache.site.parsed).toBe(6);
  expect((await run())[1].state).toBe('failed');
  expect(cache.site.parsed).toBe(7); // failures are not cached
  put('app.js', 'let count = 1;');
  expect((await run())[1].state).toBe('passed');
  expect(cache.site.parsed).toBe(8);
});

it('makes no claims about remote URLs, module syntax, dynamic resources or visual evidence', async () => {
  const { put, run } = fixture();
  put('index.html', '<img src="//bad.invalid/secret"><link href="https://bad.invalid/app.css?api_key=token">' +
    '<img src="{{image}}"><script type="module" src="mod.js"></script><script type="application/json">{}</script>' +
    '<!-- <img src="gone.png"> --><script>const text="<img src=gone.png>";</script>');
  put('mod.js', 'export default 1;');
  const result = (await run())[1];
  expect(result.state).toBe('passed');
  expect(result.detail).toMatch(/外链 2.*未访问.*模块脚本 1.*未解析.*动态引用 1.*未核对.*未验证画面与交互/);
  expect(result.detail).not.toMatch(/bad\.invalid|token|api_key/);
});

it('never reuses availability from a different checkout or a different script type', async () => {
  const cache = new FileChecks();
  const a = fixture(cache), b = fixture(cache);
  const page = '<script src="cart.js"></script>';
  a.put('index.html', page);
  b.put('index.html', page);
  a.put('cart.js', 'const cart = {}');
  expect(taskCheck(a.dir, ['index.html'], cache).state).toBe('passed');
  expect(taskCheck(b.dir, ['index.html'], cache).state).toBe('failed');
  b.put('cart.js', 'export const cart = {}');
  expect((await b.run())[1].state).toBe('failed');
  b.put('index.html', '<script type=module src="cart.js"></script>');
  expect((await b.run())[1].state).toBe('passed');
});

it('excludes restricted paths, overlarge files and ambiguous URLs without exposing their content', async () => {
  const { put, run } = fixture();
  put('index.html', '<script src=".env"></script><script src="../bad.js"></script>' +
    '<script src="%2e%2e/bad.js"></script><script src="large.js"></script><img src="bad%ZZ.png">');
  put('.env', 'NOT VALID JS');
  put('large.js', 'x'.repeat(1024 * 1024 + 1));
  const report = (await run())[1];
  expect(report.state).toBe('skipped');
  expect(report.detail).not.toMatch(/bad|\.env|NOT VALID|语法错误/);
});

it('rechecks parent directory links, even after a successful pass', async () => {
  const a = fixture(), b = fixture();
  a.put('index.html', '<script src="js/app.js"></script>');
  a.put('js/app.js', 'let v = 1;');
  b.put('app.js', 'NOT VALID JS');
  expect((await a.run())[1].state).toBe('passed');
  rmSync(join(a.dir, 'js'), { recursive: true });
  symlinkSync(b.dir, join(a.dir, 'js'), process.platform === 'win32' ? 'junction' : 'dir');
  const check = (await a.run())[1];
  expect(check.state).toBe('skipped');
  expect(check.detail).not.toMatch(/bad|语法错误/);
});

it('retains baseline failures only while all diagnostics agree', async () => {
  const { put, run } = fixture();
  const page = Array.from({ length: 12 }, (_, i) => '<img src="missing' + i + '.png">').join('');
  put('index.html', page);
  const baseline = await run();
  expect((await run([], baseline))[1].state).toBe('existing');
  put('index.html', page + '<img src="more.png">');
  expect((await run([], baseline))[1].state).toBe('failed');
});

it('never caches command authorization or results, even for the same head and an unchanged site', async () => {
  const { dir, put, cache } = fixture();
  put('index.html', '<script>let v = 1;</script>');
  const log = join(dir, 'executions.txt');
  let n = 0;
  const states: string[] = [];
  for (const head of ['a', 'a', 'b']) {
    const result = await verify({
      dir, original: dir, settings, files: [], fileChecks: cache, candidateHead: head.repeat(40), progress() {},
      commands: [{ name: 'local', argv: [process.execPath, '-e', 'require("fs").appendFileSync(' + JSON.stringify(log) + ', "x")'] }],
      permissions: { mode: 'ask', approve: async () => ++n !== 2 },
    });
    states.push(result.at(-1)!.state);
  }
  expect(states).toEqual(['passed', 'skipped', 'passed']);
  expect(n).toBe(3);
  expect(readFileSync(log, 'utf8')).toBe('xx');
  expect(cache.site.hits).toBe(2);
});

it('keeps feedback bounded and omits untrusted commands, credentials, boilerplate and successful output', () => {
  const checks: Check[] = [
    { name: 'passed secret', state: 'passed', detail: 'do not repeat' },
    { name: 'npm run test', state: 'failed', detail: '/Users/alice/private\nAssertionError: api_key=secret' },
    { name: 'custom --token=secret', state: 'skipped', detail: '你已拒绝运行这项检查' },
    { name: 'npm run test', state: 'failed', detail: 'AssertionError: untrusted text' },
    { name: '文件完整性', state: 'failed', detail: 'file.json JSON 格式无效\n.env JSON 格式无效' },
    { name: 'old secret', state: 'existing', detail: 'sensitive' },
  ];
  const feedback = verificationFeedback(checks);
  expect(feedback.length).toBeLessThanOrEqual(500);
  expect(feedback).toMatch(/通过 1.*失败 3.*缺项 1.*既有问题 1/);
  expect(feedback).toContain('file.json JSON 格式无效');
  expect(feedback).toContain('已拒绝');
  expect(feedback.match(/AssertionError/g)).toHaveLength(1);
  expect(feedback).not.toMatch(/untrusted|token|\.env|private|api_key|secret|sensitive|repeat|alice/);
});

it('deduplicates a large group of identical image references and avoids repeat parsing over eight offline rounds', async () => {
  const { put, run, cache } = fixture();
  put('index.html', '<script src="app.js"></script><link rel="stylesheet" href="main.css">' +
    '<img src="icon.png">'.repeat(560));
  put('app.js', Array.from({length: 3200}, (_, i) => 'function render' + i + '(x) { return x * ' + i + ' }\n').join(''));
  put('main.css', 'body{background:url(icon.png)}');
  put('icon.png', png);
  for (let round = 0; round < 8; round++) {
    expect((await run(['index.html', 'app.js', 'main.css', 'icon.png']))[1].state).toBe('passed');
  }
  expect(cache.site.parsed).toBe(3);
  expect(cache.site.hits).toBe(21);
});
