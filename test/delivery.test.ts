import { beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigSchema,
  createProject,
  executePlan,
  isQuotaOrRateLimitError,
  normalizePlan,
  type AgentId,
  type HubEvent,
} from '../src/core/index.js';
import { readProjectContext } from '../src/core/context.js';
import { MockAdapter, git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => {
  process.env.AGENT_HUB_HOME = tempDir();
});
const plan = normalizePlan({
  tasks: [{ id: 'job', type: 'backend', title: 'save file', instructions: 'write a file' }],
}).plan!;
const available = new Set<AgentId>(['codex', 'gemini', 'claude']);
function options(cwd: string, codex: MockAdapter, verification = {}) {
  const other = (id: AgentId) => new MockAdapter(id, () => ({ ok: false, error: 'unexpected call' }));
  return {
    cwd,
    config: ConfigSchema.parse({ verification }),
    available,
    adapters: { codex, gemini: other('gemini'), claude: other('claude') },
  };
}
function writer(text = 'bad') {
  return new MockAdapter('codex', (_, opts) => {
    writeFileSync(join(opts.cwd, 'file.txt'), text);
    return { text: 'done' };
  });
}
const read = (dir: string) => readFileSync(join(dir, 'file.txt'), 'utf8');
const commands = [
  [
    'node',
    '-e',
    "const fs=require('node:fs'); if(fs.existsSync('file.txt')&&fs.readFileSync('file.txt','utf8')!=='ok'){console.error('file.txt invalid');process.exit(1)}",
  ],
];

describe('reliable delivery', () => {
  it('imports existing projects without writing a placeholder or hiding rules', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'AGENTS.md'), 'always test');
    writeFileSync(join(dir, 'CLAUDE.md'), 'keep history');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-m', 'rules');
    await createProject({ name: 'Demo', existingDir: dir, context: 'my note' }, ConfigSchema.parse({}));
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(dir, 'PROJECT.md'))).toBe(false);
    for (const text of ['always test', 'keep history', 'my note', 'README.md'])
      expect(readProjectContext(dir)).toContain(text);
    expect((await executePlan(plan, options(dir, writer()))).mode).toBe('worktree');
  });

  it('keeps project-specific checks out of the global configuration form', async () => {
    const { getConfigSnapshot, saveConfigLayer } = await import('../desktop/electron/settings.js');
    const dir = makeRepo();
    const restricted = saveConfigLayer('project', { verification: { commands } }, dir);
    expect(restricted.effective.verification.commands).toEqual([]);
    const { decideProjectConfig } = await import('../src/core/config.js');
    decideProjectConfig(dir, restricted.projectTrust!.fingerprint, true);
    const cfg = getConfigSnapshot(dir);
    expect(cfg.effective.verification.commands).toEqual(commands);
    expect(cfg.globalEffective.verification.commands).toEqual([]);
    const saved = saveConfigLayer('global', { ...cfg.globalEffective }, dir);
    expect(saved.effective.verification.commands).toEqual(commands);
    expect(getConfigSnapshot(makeRepo()).effective.verification.commands).toEqual([]);
  });

  it('keeps failed commits intact and never emits successful completion', async () => {
    const dir = makeRepo();
    const hooks = tempDir();
    git(dir, 'config', 'core.hooksPath', hooks);
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const events: HubEvent[] = [];
    const run = await executePlan(plan, { ...options(dir, writer()), onEvent: (ev) => events.push(ev) });
    expect(run.ok).toBe(false);
    expect(run.results[0].error).toContain('提交失败');
    expect(events.filter((e) => e.type === 'task-done')).toMatchObject([{ result: { ok: false } }]);
    expect(read(run.results[0].keptWorktree!)).toBe('bad');
    expect(existsSync(join(dir, 'file.txt'))).toBe(false);
  });

  it('does not publish a failing candidate and enforces the configured cap', async () => {
    const dir = makeRepo();
    const opts = options(dir, writer(), { commands });
    const run = await executePlan(plan, opts);
    expect(run.ok).toBe(false);
    expect(run.delivery?.verification.status).toBe('failed');
    expect(run.delivery?.verification.repairs.map((r) => r.agent)).toEqual(['codex', 'claude']);
    expect(read(run.delivery!.candidateDir!)).toBe('bad');
    expect(existsSync(join(dir, 'file.txt'))).toBe(false);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(run.startSha);
  });

  it('rechecks a repair before updating the original, recording the responsible agent', async () => {
    const dir = makeRepo();
    const opts = options(dir, writer(), { commands, repairAgent: 'gemini' });
    opts.adapters.gemini = writer('ok');
    const run = await executePlan(plan, opts);
    expect(run.delivery).toMatchObject({
      published: true,
      verification: { status: 'passed', repairs: [{ agent: 'gemini' }] },
    });
    expect(read(dir)).toBe('ok');
    expect(git(dir, 'branch', '--list', 'agent-hub/*')).toBe('');
  });

  it('holds a repair that removes the task output to make the check pass', async () => {
    const dir = makeRepo();
    const opts = options(dir, writer(), { commands, repairAgent: 'gemini' });
    opts.adapters.gemini = new MockAdapter('gemini', (_, request) => {
      unlinkSync(join(request.cwd, 'file.txt'));
      writeFileSync(join(request.cwd, 'unrelated.txt'), 'other change');
      return {};
    });
    const run = await executePlan(plan, opts);
    expect(run.delivery?.published).toBe(false);
    expect(run.delivery?.verification.checks.at(-1)).toMatchObject({ name: '交付清单', state: 'failed' });
    expect(existsSync(join(dir, 'unrelated.txt'))).toBe(false);
  });

  it('never runs a subdirectory task at the root of its parent repo', async () => {
    const dir = makeRepo();
    const child = join(dir, 'child');
    mkdirSync(child);
    const agent = writer();
    await expect(executePlan(plan, { ...options(child, agent), isolation: 'worktree' })).rejects.toThrow('子目录');
    expect(agent.calls).toHaveLength(0);
  });

  it('does not replace an ignored local file when publishing', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, '.gitignore'), 'file.txt\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-m', 'ignore file');
    writeFileSync(join(dir, 'file.txt'), 'local');
    const agent = new MockAdapter('codex', (_, opts) => {
      writeFileSync(join(opts.cwd, 'file.txt'), 'worker');
      git(opts.cwd, 'add', '--force', 'file.txt');
      return {};
    });
    const run = await executePlan(plan, options(dir, agent));
    expect(run.delivery?.published).toBe(false);
    expect(read(dir)).toBe('local');
  });

  it('distinguishes an unchanged old failure from a new regression', async () => {
    const dir = makeRepo();
    const agent = writer();
    const run = await executePlan(
      plan,
      options(dir, agent, { commands: [['node', '-e', "console.error('old issue');process.exit(1)"]] }),
    );
    expect(run.delivery?.verification.status).toBe('unverified');
    expect(run.delivery?.verification.checks.at(-1)?.state).toBe('existing');
    expect(agent.calls.length).toBe(1);
  });

  it('keeps changes made to the original during a run', async () => {
    const dir = makeRepo();
    const agent = new MockAdapter('codex', (_, opts) => {
      writeFileSync(join(dir, 'file.txt'), 'user');
      writeFileSync(join(opts.cwd, 'file.txt'), 'agent');
      return {};
    });
    const run = await executePlan(plan, options(dir, agent));
    expect(run.ok).toBe(false);
    expect(read(dir)).toBe('user');
    expect(read(run.delivery!.candidateDir!)).toBe('agent');
  });

  it('records cancellation and leaves the working copy recoverable', async () => {
    const dir = makeRepo();
    const ac = new AbortController();
    const agent = new MockAdapter('codex', (_, opts) => {
      writeFileSync(join(opts.cwd, 'file.txt'), 'draft');
      ac.abort();
      return {};
    });
    const run = await executePlan(plan, { ...options(dir, agent), signal: ac.signal });
    expect(run.delivery?.outcome).toBe('cancelled');
    expect(read(run.results[0].keptWorktree!)).toBe('draft');
    expect(existsSync(join(dir, 'file.txt'))).toBe(false);
  });

  it('handles adapter exceptions, no-op workers and non-quota failures', async () => {
    const dir = tempDir();
    const agent = new MockAdapter('codex', () => {
      throw new Error('network');
    });
    expect((await executePlan(plan, options(dir, agent))).results[0].error).toContain('network');
    expect((await executePlan(plan, options(dir, new MockAdapter('codex', () => ({}))))).ok).toBe(false);
    expect(isQuotaOrRateLimitError('compile failed', 'implement quota limits')).toBe(false);
    expect(isQuotaOrRateLimitError('tests failed in quota.ts')).toBe(false);
    expect(isQuotaOrRateLimitError('disk quota exceeded')).toBe(false);
  });

  it('discovers scripts, leaves generated files behind in the disposable verification copy', async () => {
    const dir = makeRepo();
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: "node -e \"require('fs').writeFileSync('artifact','ok')\"" } }),
    );
    git(dir, 'add', 'package.json');
    git(dir, 'commit', '-m', 'test script');
    const run = await executePlan(plan, options(dir, writer()));
    expect(run.delivery?.verification.checks).toContainEqual(
      expect.objectContaining({ name: 'npm run test', state: 'passed' }),
    );
    expect(existsSync(join(dir, 'artifact'))).toBe(false);
  });
});

describe('verification and recovery', () => {
  it('resumes after the controller dies, reusing committed tasks and leaving the unfinished worktree alone', async () => {
    const { spawnSync } = await import('node:child_process');
    const { readdirSync } = await import('node:fs');
    const { interrupted } = await import('../src/core/recovery.js');
    const dir = makeRepo();
    const two = normalizePlan({ tasks: [plan.tasks[0], { ...plan.tasks[0], id: 'later', dependsOn: ['job'] }] }).plan!;
    const code = `
      import { executePlan, ConfigSchema } from './src/core/index.ts';
      import { writeFileSync } from 'node:fs';
      const adapter = { run: async (p, opts) => {
        if (p.includes('你的任务：later')) {
          writeFileSync(opts.cwd + '/unfinished.txt', 'draft');
          process.exit(77);
        }
        writeFileSync(opts.cwd + '/first.txt', 'saved');
        return {ok:true,text:'first done',durationMs:1};
      }};
      await executePlan(${JSON.stringify(two)}, {cwd:${JSON.stringify(dir)}, config:ConfigSchema.parse({}),
        adapters:{codex:adapter},available:new Set(['codex'])});
    `;
    const proc = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(proc.status, proc.stderr).toBe(77);
    const [id] = readdirSync(join(process.env.AGENT_HUB_HOME!, 'runs'));
    const old = interrupted(id, dir)!;
    expect(old.data.results.map((r) => r.task.id)).toEqual(['job']);
    const agent = writer('ok');
    const run = await executePlan(two, { ...options(dir, agent), resumeRunId: id });
    expect(run.ok, run.delivery?.error).toBe(true);
    expect(agent.calls).toHaveLength(1);
    expect(readFileSync(join(dir, 'first.txt'), 'utf8')).toBe('saved');
    expect(readFileSync(join(old.data.worktreeRoot, 'later', 'unfinished.txt'), 'utf8')).toBe('draft');
    expect(read(dir)).toBe('ok');
  }, 15000);

  it('keeps a failed candidate when checks time out and does not spend repair calls', async () => {
    const dir = makeRepo();
    const agent = writer();
    const run = await executePlan(
      plan,
      options(dir, agent, {
        timeoutSeconds: 1,
        commands: [['node', '-e', "if(require('fs').existsSync('file.txt'))setTimeout(()=>{},10000)"]],
      }),
    );
    expect(run.ok).toBe(false);
    expect(run.results[0].status).toBe('held');
    expect(run.delivery?.verification.checks.at(-1)?.detail).toBe('验收超时');
    expect(agent.calls).toHaveLength(1);
  }, 10000);

  it('detects the supported toolchains and checks broken HTML links', async () => {
    const { discoverChecks, taskCheck } = await import('../src/core/verification.js');
    const cwd = tempDir();
    writeFileSync(join(cwd, 'index.html'), '<script src="missing.js"></script>');
    expect(taskCheck(cwd, ['index.html']).state).toBe('failed');
    for (const file of ['Cargo.toml', 'Package.swift', 'pyproject.toml']) writeFileSync(join(cwd, file), '');
    for (const name of ['Tests', 'tests']) mkdirSync(join(cwd, name), { recursive: true });
    const found = discoverChecks(cwd, ConfigSchema.parse({}).verification);
    expect(found.map((c) => c.name)).toEqual([
      'python3 -m compileall -q .',
      'python3 -m pytest -q',
      'cargo check',
      'cargo test',
      'swift build',
      'swift test',
    ]);
  });

  it('detects edits to existing dirty files and can disable checks explicitly', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'file.txt'), 'user');
    const opts = options(dir, writer('ok'), { enabled: false, commands });
    await expect(executePlan(plan, { ...opts, isolation: 'worktree' })).rejects.toThrow('未提交');
    const run = await executePlan(plan, opts);
    expect(run.results[0].filesChanged).toEqual(['file.txt']);
    expect(run.delivery?.verification.status).toBe('unverified');
    expect(run.delivery?.verification.checks[0].detail).toBe('已关闭');
  });

  it('does not misread QA logs or invalid model replies as successful tasks', async () => {
    const { fakeBin } = await import('./helpers.js');
    const { ClaudeAdapter, GeminiAdapter } = await import('../src/core/index.js');
    const cwd = tempDir();
    const bin = fakeBin(cwd, 'broken', 'console.log("{}");');
    const { agents } = ConfigSchema.parse({});
    for (const adapter of [
      new ClaudeAdapter({ ...agents.claude, bin }),
      new GeminiAdapter({ ...agents.gemini, bin }),
    ]) {
      const result = await adapter.run('hello', { cwd, mode: 'worker' });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('格式异常');
    }
  });
});

it('checks a real local Node server and stops it after the HTTP response', async () => {
  const { smoke } = await import('../src/core/smoke.js');
  const dir = tempDir();
  writeFileSync(
    join(dir, 'server.cjs'),
    "require('node:http').createServer((req,res)=>res.end('ok')).listen(+process.env.PORT, process.env.HOST)",
  );
  expect(await smoke(dir, 'server.cjs', 'startup', 3000)).toMatchObject({ state: 'passed', detail: 'HTTP 200' });
});

it('isolates failed repair attempts from later repairs and never publishes partial files', async () => {
  const dir = makeRepo();
  const opts = options(dir, writer(), { commands, repairAgent: 'gemini' });
  opts.adapters.gemini = new MockAdapter('gemini', (_, request) => {
    writeFileSync(join(request.cwd, 'scratch.txt'), 'should disappear');
    writeFileSync(join(request.cwd, 'file.txt'), 'half fixed');
    return { ok: false, error: 'repair stopped' };
  });
  opts.adapters.claude = new MockAdapter('claude', (_, request) => {
    expect(read(request.cwd)).toBe('bad');
    expect(existsSync(join(request.cwd, 'scratch.txt'))).toBe(false);
    writeFileSync(join(request.cwd, 'file.txt'), 'ok');
    return { text: 'fixed' };
  });
  const run = await executePlan(plan, opts);
  expect(run.delivery?.published).toBe(true);
  expect(read(dir)).toBe('ok');
  expect(existsSync(join(dir, 'scratch.txt'))).toBe(false);
  expect(git(dir, 'worktree', 'list', '--porcelain')).not.toContain('agent-hub-repair-');
}, 15000);
