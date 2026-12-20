import { readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { emptyReport, validateCandidate } from '../src/core/delivery.js';
import type { ExecuteOptions, TaskResult } from '../src/core/executor.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { snapshot, type Check } from '../src/core/verification.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const task: TaskResult = {
  task: { id: 'page', title: '首页', instructions: '生成首页', dependsOn: [], type: 'frontend' },
  agent: 'codex', ok: true, text: '完成', status: 'done', durationMs: 1,
  assignReason: 'test', filesChanged: ['index.html'],
};
const failed: Check = { name: '手机 · 页面内容', state: 'failed', detail: '页面为空' };
const passed: Check = { name: failed.name, state: 'passed' };
const read = (dir: string) => readFileSync(join(dir, 'index.html'), 'utf8');

// Only the host browser callback and worker are simulated. Use the production
// verification loop, Git repair worktree, metered dispatch and report binding.
function fixture(
  checks: (round: number, dir: string) => Check[],
  repair: (dir: string) => void = (dir) => writeFileSync(join(dir, 'index.html'), '<main>完成</main>'),
) {
  const dir = makeRepo();
  const logDir = tempDir();
  const home = tempDir();
  dirs.push(dir, logDir, home);
  vi.stubEnv('AGENT_HUB_HOME', home);
  const base = git(dir, 'rev-parse', 'HEAD');
  const before = snapshot(dir);
  writeFileSync(join(dir, 'index.html'), '<main></main>');
  git(dir, 'add', 'index.html');
  git(dir, 'commit', '-m', 'candidate');
  const head = git(dir, 'rev-parse', 'HEAD');
  const worker = new MockAdapter('codex', (_, opts) => {
    repair(opts.cwd);
    return { text: '请复验', tokens: 9 };
  });
  const seen: { round: number; dir: string }[] = [];
  const selected: { round: number; page: string }[] = [];
  const progress: string[] = [];
  const opts: ExecuteOptions = {
    cwd: dir,
    config: ConfigSchema.parse({ verification: { browserChecks: true, maxRepairRounds: 5 } }),
    adapters: meteredAdapters(dir, { codex: worker }),
    available: new Set(['codex']),
    async browserChecks({ dir: target, round }) {
      seen.push({ round, dir: target });
      return {
        checks: checks(round, target),
        select: () => { selected.push({ round, page: read(dir) }); },
      };
    },
  };
  const report = emptyReport();
  const run = (inPlace = false) => validateCandidate({
    dir, base: inPlace ? undefined : base, before, report, logDir, opts, commands: [],
    progress: (line) => progress.push(line), tasks: [task],
  });
  function unchanged() {
    expect(report.status).toBe('failed');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(read(dir)).toBe('<main></main>');
    expect(selected).toEqual([{ round: 0, page: '<main></main>' }]);
    expect(git(dir, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  }
  return { run, dir, logDir, opts, seen, selected, progress, worker, report, unchanged };
}

describe('browser acceptance in candidate delivery', () => {
  it('selects the new report only after testing the isolated repair, and tags its actual usage', async () => {
    const f = fixture((_, target) => [read(target).includes('完成') ? passed : failed]);
    await f.run();
    expect(f.report.status).toBe('passed');
    expect(f.worker.calls).toHaveLength(1);
    expect(f.seen).toEqual([{ dir: f.dir, round: 0 }, { dir: f.worker.calls[0].opts.cwd, round: 1 }]);
    expect(f.seen[1].dir).not.toBe(f.dir);
    expect(f.selected).toEqual([{ round: 0, page: '<main></main>' }, { round: 1, page: '<main>完成</main>' }]);
    expect((await usageReport(f.dir)).records).toMatchObject([
      { kind: 'repair', runId: basename(f.logDir), result: 'ok', tokens: 9 },
    ]);
  });

  it('halts on the same failure despite changing ports and retains the candidate evidence', async () => {
    const f = fixture(round => [{ ...failed, detail: 'localhost:' + (5000 + round) + ' 页面为空' }]);
    await f.run();
    f.unchanged();
    expect(f.worker.calls).toHaveLength(1);
    expect(f.progress.join(' ')).toMatch(/再次|重复/);
    expect(f.report.checks.at(-1)?.detail).toContain('5000');
  });

  it('allows a genuinely different failure to be fixed in a second isolated trial', async () => {
    const f = fixture(round => {
      if (!round) return [failed];
      if (round === 1) return [{ ...failed, detail: '图片损坏' }];
      return [passed];
    });
    await f.run();
    expect(f.report.status).toBe('passed');
    expect(f.worker.calls).toHaveLength(2);
    expect(f.selected.map(item => item.round)).toEqual([0, 2]);
  });

  it.each(['skip', 'remove', 'throw', 'replace'])('requires original assertions after a repair (%s)', async kind => {
    const f = fixture((round) => {
      if (!round) return [failed, { ...passed, name: '桌面 · 页面内容' }];
      if (kind === 'skip') return [{ ...passed, state: 'skipped' }];
      if (kind === 'throw') throw Error('浏览器退出');
      if (kind === 'replace') return [passed]; // previously passing assertion is missing
      return [];
    });
    await f.run();
    f.unchanged();
    expect(f.worker.calls).toHaveLength(1);
    expect(f.report.repairs[0].error).toContain('缺少原有检查');
  });

  it('rejects deletion of the original page even if another file remains', async () => {
    const f = fixture(round => round ? [] : [failed], dir => {
      unlinkSync(join(dir, 'index.html'));
      writeFileSync(join(dir, 'other.html'), '<main>完成</main>');
    });
    await f.run();
    f.unchanged();
    expect(f.worker.calls).toHaveLength(1);
  });

  it('does not match one passing assertion to multiple previous checks with the same name', async () => {
    const f = fixture(round => round ? [passed] : [passed, failed]);
    await f.run();
    f.unchanged();
    expect(f.worker.calls).toHaveLength(1);
  });

  it('cannot reset browser limits by failing file verification in the discarded trial', async () => {
    const f = fixture(round => round ? [passed] : [failed], dir => {
      writeFileSync(join(dir, 'index.html'), '<main>完成</main>');
      writeFileSync(join(dir, 'manifest.json'), '{');
    });
    await f.run();
    f.unchanged();
    expect(f.worker.calls.length).toBeGreaterThan(0);
    expect(f.worker.calls.length).toBeLessThanOrEqual(2);
  });

  it('retains a failed page in place without modifying the original directory', async () => {
    const f = fixture(() => [failed]);
    await f.run(true);
    f.unchanged();
    expect(f.worker.calls).toHaveLength(0);
  });

  it('does not send or retry a repair when the project daily budget is exhausted', async () => {
    const f = fixture(() => [failed]);
    saveUsageSettings(f.dir, { mode: 'balanced', dailyLimit: 1 });
    const seed = new MockAdapter('codex', () => ({}));
    await meteredAdapters(f.dir, { codex: seed }).codex!.run('seed', { cwd: f.dir, mode: 'readonly' });
    await f.run();
    f.unchanged();
    expect(f.worker.calls).toHaveLength(0);
    expect(f.report.repairs.length).toBeLessThanOrEqual(1);
    expect((await usageReport(f.dir)).today).toBe(1);
  });

  it('does not inspect or send a worker when the browser option is off', async () => {
    const f = fixture(() => [failed]);
    f.opts.config.verification.browserChecks = false;
    await f.run();
    expect(f.seen).toEqual([]);
    expect(f.worker.calls).toHaveLength(0);
  });

  it('honours an explicit denial instead of dispatching a repair', async () => {
    const f = fixture(() => [failed]);
    const approve = vi.fn(async () => false);
    f.opts.permissions = { mode: 'ask', approve };
    await f.run();
    f.unchanged();
    expect(approve).toHaveBeenCalledOnce();
    expect(f.worker.calls).toHaveLength(0);
  });
});
