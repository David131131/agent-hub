import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, executePlan, normalizePlan, type ExecuteOptions } from '../src/core/index.js';
import { decideReview } from '../src/core/review.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

const plan = normalizePlan({
  tasks: ['A', 'B'].map((id) => ({ id, type: 'general', title: id, instructions: id })),
}).plan!;

async function pause(legacy = false) {
  const cwd = realpathSync(tempDir());
  const controller = new AbortController();
  const agent = new MockAdapter('claude', (prompt, opts) => {
    if (opts.resumeId) {
      writeFileSync(join(cwd, 'C.txt'), 'after');
      return { text: 'done' };
    }
    const id = /你的任务：(\w+)/.exec(prompt)![1];
    writeFileSync(join(cwd, id + '.txt'), 'private-file-body-' + id);
    return id === 'A' ? { text: 'done' } : {
      sessionId: 'saved',
      text: 'AGENT_HUB_REQUEST {"kind":"input","question":"Continue?"}',
    };
  });
  const opts: ExecuteOptions = {
    cwd,
    isolation: 'in-place',
    config: ConfigSchema.parse({}),
    adapters: { claude: agent },
    available: new Set(['claude']),
    manualReview: true,
    signal: new AbortController().signal,
    permissions: { mode: 'auto', assist: async () => ({ text: 'yes' }) },
  };
  let file = '';
  let paused = '';
  const old = await executePlan(plan, {
    ...opts,
    signal: controller.signal,
    onEvent: (e) => { if (e.type === 'run-start') file = join(e.logDir, 'checkpoint.json'); },
    permissions: {
      mode: 'auto',
      assist: async () => {
        const checkpoint = JSON.parse(readFileSync(file, 'utf8'));
        if (legacy) delete checkpoint.jobs.B.direct;
        paused = JSON.stringify({ ...checkpoint, pid: 2147483647 });
        controller.abort();
        throw new Error('simulated interruption');
      },
    },
  });
  expect(paused).not.toContain('private-file-body-');
  renameSync(join(old.logDir, 'result.json'), join(old.logDir, 'stopped-fixture.json'));
  writeFileSync(file, paused);
  const resume = () => executePlan(plan, { ...opts, resumeRunId: old.runId });
  return { resume, cwd, file, paused, agent };
}

it('verifies the entire in-place run but only restores edits made after the last restart', async () => {
  const { resume, cwd, file, paused, agent } = await pause();
  const run = await resume();
  const d = run.delivery!;
  expect(d.verification.files).toEqual(['A.txt', 'B.txt', 'C.txt']);
  expect(d.outcome, d.error).toBe('completed');
  expect(d.recovery).toMatchObject({ beforeFiles: ['A.txt', 'B.txt'], undoFiles: ['C.txt'] });
  expect(run.results.map((r) => r.filesChanged)).toEqual([['A.txt'], ['B.txt', 'C.txt']]);
  expect(d.verification.checks[0]).toMatchObject({ state: 'passed', detail: expect.stringContaining('3 个文件') });
  expect(readFileSync(file, 'utf8')).toBe(paused);
  await expect(resume()).rejects.toThrow();
  expect(agent.calls).toHaveLength(3);
  const decision = await decideReview(cwd, run.runId, d.undoKey!, 'undo');
  expect(decision.delivery?.outcome).toEqual('reverted');
  expect(existsSync(join(cwd, 'C.txt'))).toBe(false);
  expect(readFileSync(join(cwd, 'A.txt'), 'utf8')).toBe('private-file-body-A');
  expect(readFileSync(join(cwd, 'B.txt'), 'utf8')).toBe('private-file-body-B');
});

it('retains the original legacy checkpoint and marks an unknown in-place range for review', async () => {
  const { resume, file, paused } = await pause(true);
  const d = (await resume()).delivery!;
  expect(readFileSync(file, 'utf8')).toBe(paused);
  expect(d.recovery).toMatchObject({ incomplete: true, beforeFiles: ['A.txt'], undoFiles: ['C.txt'] });
  expect(d.verification.files).toEqual(['A.txt', 'C.txt']);
  expect(d.verification.checks).toContainEqual(expect.objectContaining({ state: 'skipped', detail: expect.stringContaining('复核') }));
  expect(d.verification.checks).not.toContainEqual(expect.objectContaining({ name: '交付清单', state: 'failed' }));
});

it('does not adopt changed pre-interruption files or dispatch a continuation into them', async () => {
  const { resume, cwd, file, paused, agent } = await pause();
  writeFileSync(join(cwd, 'B.txt'), 'outside change');
  await expect(resume()).rejects.toThrow('现场已改变');
  expect(readFileSync(file, 'utf8')).toBe(paused);
  expect(agent.calls).toHaveLength(2);
});

it('refuses invalid saved change paths before verification or dispatch', async () => {
  const { resume, file, paused, agent } = await pause();
  const invalid = JSON.parse(paused);
  invalid.jobs.B.direct.files.push('../outside.txt');
  writeFileSync(file, JSON.stringify(invalid));
  await expect(resume()).rejects.toThrow('清单无效');
  expect(agent.calls).toHaveLength(2);
});
