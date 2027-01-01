import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolatedGitEnv } from '../src/core/commands.js';
import { inspectStageTests, stageWarningText } from '../desktop/electron/workSessions/validation99/index.js';

let dir: string;
function git(...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=' + devNull, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...isolatedGitEnv },
  }).trim();
}
function file(name: string, body: string | Buffer) {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}
function commit() {
  git('add', '-A');
  git('-c', 'user.name=Local', '-c', 'user.email=local@example.invalid', 'commit', '--allow-empty', '-qm', 'stage');
  return git('rev-parse', 'HEAD');
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hub-stage-'));
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('cross-stage acceptance checks', () => {
  it('flags each new placeholder expectation at its committed line without returning its source', async () => {
    const base = commit();
    const name = 'test/replay-base.test.mjs';
    file(name, [
      "test('valid routes', () => {",
      '  assert.deepEqual(out.results, [',
      "    { id: 'h1', code: 'NOT_IMPLEMENTED' },",
      "    { id: 't-old', code: 'OUT_OF_ORDER' },",
      "    { id: 's1', code: 'NOT_IMPLEMENTED' },",
      "    { id: 'c1', code: 'NOT_IMPLEMENTED' },",
      '  ])',
      '})',
    ].join('\r\n'));
    const head = commit();
    file(name, 'assert.ok(true)'); // The working tree and index do not define either endpoint.
    git('add', name);
    const warnings = await inspectStageTests(dir, base, head);
    expect(warnings).toEqual([3, 5, 6].map(line => ({ kind: 'placeholder', file: name, line })));
    expect(stageWarningText(warnings)).toContain('暂停');
    expect(stageWarningText(warnings)).toContain('核对');
    expect(stageWarningText(warnings)).not.toContain(name);
  });

  it('ignores unmodified history, normal new tests and markers in product code', async () => {
    file('old.spec.ts', "expect(code).toBe('NOT_IMPLEMENTED')");
    const base = commit();
    file('src/contest.ts', "throw new Error('NOT_IMPLEMENTED')");
    file('stock.mjs', "return 'NOT_IMPLEMENTED'");
    file('tests/new.spec.ts', "expect(code).toBe('OK')");
    const head = commit();
    expect(await inspectStageTests(dir, base, head)).toEqual([]);
    expect(await inspectStageTests(dir, head, head)).toEqual([]);
    expect(stageWarningText([])).toBe('');
  });

  it('reports modified and removed tests, even on a rename, without attributing an unchanged assertion to this stage', async () => {
    const old = "expect(code).toBe('NOT_IMPLEMENTED')";
    file('src/cart.spec.ts', old);
    file('test_old.py', 'assert valid');
    file('account_test.go', 'valid');
    const base = commit();
    file('src/cart.spec.ts', 'const code = getCode()\n' + old);
    rmSync(join(dir, 'test_old.py'));
    renameSync(join(dir, 'account_test.go'), join(dir, 'account.go'));
    const warnings = await inspectStageTests(dir, base, commit());
    expect(warnings).toHaveLength(3);
    expect(warnings).toEqual(expect.arrayContaining([
      { kind: 'changed', file: 'src/cart.spec.ts' },
      { kind: 'removed', file: 'test_old.py' },
      { kind: 'removed', file: 'account_test.go' },
    ]));
    expect(stageWarningText(warnings)).toMatch(/修改.*删除|删除.*修改/);
  });

  it('recognizes temporary expectations added to existing cases and Unicode names', async () => {
    const name = 'src/__tests__/订单 甲.ts';
    file(name, 'expect(code).toBe("OK")');
    const base = commit();
    file(name, 'expect(code).toBe("OK")\nexpect(code).toBe("暂未实现")');
    file('cart.spec.js', "assert.throws(() => cart(), /not yet implemented/i)");
    file('LedgerTest.java', 'assertThrows(NotImplementedException.class, () -> open());');
    const warnings = await inspectStageTests(dir, base, commit());
    expect(warnings).toEqual(expect.arrayContaining([
      { kind: 'changed', file: name },
      { kind: 'placeholder', file: name, line: 2 },
      { kind: 'placeholder', file: 'cart.spec.js', line: 1 },
      { kind: 'placeholder', file: 'LedgerTest.java', line: 1 },
    ]));
  });

  it('reports unreadable test blobs and preserves other evidence', async () => {
    const base = commit();
    file('tests/opaque.ts', Buffer.from([0xff, 0xfe, 0x61]));
    file('tests/data.js', Buffer.from([65, 0, 66]));
    file('tests/large.ts', 'a'.repeat(512 * 1024));
    file('test.js', "expect(value).toBe('NOT_IMPLEMENTED')");
    const warnings = await inspectStageTests(dir, base, commit());
    expect(warnings).toEqual(expect.arrayContaining([
      { kind: 'unknown', file: 'tests/opaque.ts' },
      { kind: 'unknown', file: 'tests/data.js' },
      { kind: 'unknown', file: 'tests/large.ts' },
      { kind: 'placeholder', file: 'test.js', line: 1 },
    ]));
  });

  it('does not run project scripts, diff drivers, textconv, fsmonitor or a project-local git', async () => {
    const base = commit();
    file('.gitattributes', '*.test.js diff=local');
    file('work.test.js', "expect(value).toBe('NOT_IMPLEMENTED')");
    file('package.json', JSON.stringify({ scripts: { test: 'echo ran > sentinel' } }));
    file('git', '#!/bin/sh\necho ran > sentinel\n');
    chmodSync(join(dir, 'git'), 0o755);
    const head = commit();
    for (const option of ['diff.local.command', 'diff.local.textconv', 'diff.external', 'core.fsmonitor'])
      git('config', option, 'echo ran > sentinel');
    vi.stubEnv('PATH', dir + delimiter + process.env.PATH);
    expect(await inspectStageTests(dir, base, head)).toEqual([{ kind: 'placeholder', file: 'work.test.js', line: 1 }]);
    expect(existsSync(join(dir, 'sentinel'))).toBe(false);
  });

  it('does not treat unreadable, invalid or non-commit revisions as clean', async () => {
    const base = commit();
    for (const bad of ['--help', 'HEAD', 'a'.repeat(40), git('rev-parse', 'HEAD^{tree}')]) {
      const warnings = await inspectStageTests(dir, base, bad);
      expect(warnings).toEqual([{ kind: 'unknown', file: '' }]);
      expect(stageWarningText(warnings)).toContain('核对');
      expect(JSON.stringify(warnings)).not.toContain(dir);
    }
    expect(await inspectStageTests(join(dir, 'missing'), base, base)).toEqual([{ kind: 'unknown', file: '' }]);
  });

  it('does not follow symbolic links or expose restricted file names', async () => {
    const base = commit();
    file('tests/.env.staging', 'do not disclose');
    file('link-target', '/private/secret/NOT_IMPLEMENTED');
    git('add', 'tests/.env.staging');
    const object = git('hash-object', '-w', '--', 'link-target');
    git('update-index', '--add', '--cacheinfo', '120000,' + object + ',src/link.test.js');
    git('-c', 'user.name=Local', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'link');
    const warnings = await inspectStageTests(dir, base, git('rev-parse', 'HEAD'));
    expect(warnings).toEqual([{ kind: 'unknown', file: 'src/link.test.js' }, { kind: 'unknown', file: '' }]);
    expect(stageWarningText([{ kind: 'unknown', file: '/private/path/to/secret' }])).not.toContain('private');
  });

  it('finds duplicate new temporary lines and keeps skipped tests visible', async () => {
    const marker = 'expect(code).toBe("NOT_IMPLEMENTED")';
    file('src/one.test.ts', marker);
    const base = commit();
    file('src/one.test.ts', [marker, marker, 'it.skip("valid input", exercise)'].join('\n'));
    expect(await inspectStageTests(dir, base, commit())).toEqual([
      { kind: 'changed', file: 'src/one.test.ts' },
      { kind: 'placeholder', file: 'src/one.test.ts', line: 2 },
      { kind: 'placeholder', file: 'src/one.test.ts', line: 3 },
    ]);
  });

  it('marks an incomplete scan explicitly when the warning, file or byte budget is reached', async () => {
    let base = commit();
    file('many.test.ts', 'it.todo("waiting")\n'.repeat(45));
    let head = commit();
    const warnings = await inspectStageTests(dir, base, head);
    expect(warnings).toHaveLength(32);
    expect(warnings.at(-1)).toEqual({ kind: 'unknown', file: '' });
    base = head;
    for (let i = 0; i < 101; i++) file('test/case-' + i + '.js', 'ok()');
    head = commit();
    expect(await inspectStageTests(dir, base, head)).toEqual([{ kind: 'unknown', file: '' }]);
    base = head;
    for (let i = 0; i < 9; i++) file('test/case-' + i + '.js', 'a'.repeat(250 * 1024));
    expect((await inspectStageTests(dir, base, commit())).at(-1)?.kind).toBe('unknown');
  });
});
