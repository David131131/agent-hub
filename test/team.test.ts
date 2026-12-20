import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, Hub, executePlan, loadConfig, saveTeam, type Plan } from '../src/core/index.js';
import { readProjectContext } from '../src/core/context.js';
import { taskPrompt } from '../src/core/prompts.js';
import { MockAdapter, git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => vi.unstubAllEnvs());

const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  dependsOn,
  instructions: 'deliver ' + id,
  agent: 'claude' as const,
  type: 'frontend' as const,
});
const plan: Plan = { goal: 'site', summary: 'site', tasks: [task('a'), task('b'), task('c', ['a'])] };
const unused = (id: 'claude' | 'codex' | 'gemini') =>
  new MockAdapter(id, () => {
    throw new Error('unexpected call to ' + id);
  });
const config = ConfigSchema.parse({ verification: { enabled: false }, review: false });
it.each(['worktree', 'snapshot'] as const)(
  'runs two Claude workers concurrently, hands off only dependencies in %s',
  async (isolation) => {
    const cwd = makeRepo();
    const head = git(cwd, 'rev-parse', 'HEAD');
    if (isolation === 'snapshot') {
      writeFileSync(join(cwd, 'README.md'), 'staged');
      git(cwd, 'add', 'README.md');
      writeFileSync(join(cwd, 'README.md'), 'local edits');
      writeFileSync(join(cwd, 'untracked.txt'), 'keep');
      writeFileSync(join(cwd, '.env'), 'test credentials');
    }
    // A slower Windows worktree setup must not turn real overlap into a race
    // against a fixed sleep. Only the two independent tasks can open this gate.
    const active = new Set<string>();
    let release!: () => void;
    const together = new Promise<void>((resolve) => { release = resolve; });
    let overlapped = false;
    const dirs = new Set<string>();
    const claude = new MockAdapter('claude', async (prompt, opts) => {
      const id = /你的任务：(\w+)/.exec(prompt)![1];
      expect(opts.resumeId).toBeUndefined();
      dirs.add(opts.cwd);
      if (isolation === 'snapshot') {
        expect(readFileSync(join(opts.cwd, 'README.md'), 'utf8')).toBe('local edits');
        expect(existsSync(join(opts.cwd, '.env'))).toBe(false);
      }
      if (id === 'c') {
        expect(prompt).toContain('a.txt');
        expect(prompt).toContain('contract-A');
        expect(prompt).not.toContain('irrelevant-B');
        expect(prompt.length).toBeLessThan(2200);
        expect(readFileSync(join(opts.cwd, 'a.txt'), 'utf8')).toBe('a');
      }
      if (id === 'a' || id === 'b') {
        active.add(id);
        if (active.size === 2) {
          overlapped = true;
          release();
        }
        // Fail a serial scheduler without hanging the executor or its cleanup.
        const watchdog = setTimeout(release, 15_000);
        try {
          await together;
        } finally {
          clearTimeout(watchdog);
          active.delete(id);
        }
      }
      opts.onOutput?.('Claude · 写入文件\n', 'stdout', 'write');
      writeFileSync(join(opts.cwd, id + '.txt'), id);
      return { text: id === 'a' ? 'x'.repeat(5000) + '\n交接约定：contract-A' : 'irrelevant-B' };
    });
    const run = await executePlan(plan, {
      cwd,
      config,
      adapters: { claude, codex: unused('codex'), gemini: unused('gemini') },
      isolation,
      available: new Set(['claude', 'codex', 'gemini']),
    });
    expect(run.ok, JSON.stringify(run.results.map((r) => r.error)) + run.delivery?.error).toBe(true);
    expect(overlapped, 'workers a and b must both enter before either can finish').toBe(true);
    expect(dirs.size).toBe(3);
    expect(readFileSync(join(run.logDir, 'steps/a.md'), 'utf8')).toContain('contract-A');
    expect(readFileSync(join(run.logDir, 'steps/a.jsonl'), 'utf8')).toContain('写入文件');
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c');
    if (isolation === 'snapshot') {
      expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(git(cwd, 'show', ':README.md')).toBe('staged');
      expect(readFileSync(join(cwd, 'README.md'), 'utf8')).toBe('local edits');
      expect(readFileSync(join(cwd, 'untracked.txt'), 'utf8')).toBe('keep');
    }
  },
);
it('holds a snapshot if the user changes the original', async () => {
  const cwd = makeRepo();
  const claude = new MockAdapter('claude', (_, o) => {
    writeFileSync(join(o.cwd, 'page.html'), '<b>page</b>');
    writeFileSync(join(cwd, 'README.md'), 'user');
    return { text: 'ok' };
  });
  const run = await executePlan(
    { ...plan, tasks: [task('a')] },
    {
      cwd,
      config,
      isolation: 'snapshot',
      available: new Set(['claude']),
      adapters: { claude, codex: unused('codex'), gemini: unused('gemini') },
    },
  );
  expect(run.delivery?.published).toBe(false);
  expect(run.delivery?.error).toContain('原项目已改变');
  expect(existsSync(join(cwd, 'page.html'))).toBe(false);
  expect(existsSync(join(run.delivery!.candidateDir!, 'page.html'))).toBe(true);
});
it('supports a project with no Claude, switches Lead without sharing CLI sessions and excludes disabled members', async () => {
  const cwd = makeRepo(),
    other = makeRepo();
  saveTeam(cwd, { lead: 'codex', reviewer: 'gemini', enabledAgents: ['codex', 'gemini'] });
  expect(loadConfig(other).lead).toBe('claude');
  expect(git(cwd, 'status', '--short')).toBe('');
  const claude = new MockAdapter('claude', () => ({}), { installed: false });
  const codex = new MockAdapter('codex', (_, o) =>
    o.mode === 'readonly'
      ? { structured: { reply: 'prior answer', plan: null }, sessionId: 'private' }
      : (writeFileSync(join(o.cwd, 'work.txt'), 'feature'), { text: 'ok' }),
  );
  const gemini = new MockAdapter('gemini', (_, o) =>
    o.schema ? { structured: { reply: 'switch', plan: null } } : { text: 'review' },
  );
  const adapters = { claude, codex, gemini };
  const hub = await Hub.open(cwd, { adapters });
  await hub.chat('prior request');
  const result = await hub.execute({ ...plan, tasks: [task('a')] });
  expect(result.reviewer).toBe('gemini');
  expect(result.run.results[0].agent).toBe('codex');
  hub.updateRuntime(ConfigSchema.parse({ lead: 'gemini', enabledAgents: ['gemini'] }), adapters);
  await hub.chat('continue');
  expect(gemini.calls.at(-1)?.opts.resumeId).toBeUndefined();
  expect(gemini.calls.at(-1)?.prompt).toContain('prior request');
  expect(gemini.calls.at(-1)?.prompt).toContain('work.txt');
  expect(claude.calls).toHaveLength(0);
  expect(() => saveTeam(cwd, { enabledAgents: ['codex'], lead: 'claude' })).toThrow();
  expect(loadConfig(cwd).lead).toBe('codex');
  saveTeam(cwd, null);
  expect(loadConfig(cwd).lead).toBe('claude');
});

it('keeps a single enabled model on task, review and quota exhaustion', async () => {
  const cwd = tempDir();
  const claude = unused('claude'),
    gemini = unused('gemini');
  const codex = new MockAdapter('codex', (_, o) =>
    o.mode === 'worker' ? { ok: false, error: 'quota exceeded' } : { text: 'no delivery' },
  );
  const hub = await Hub.open(cwd, {
    config: ConfigSchema.parse({ enabledAgents: ['codex'], lead: 'codex', reviewer: 'claude' }),
    adapters: { claude, codex, gemini },
  });
  const result = await hub.execute({ ...plan, tasks: [task('a')] });
  expect(result.run.ok).toBe(false);
  expect(result.reviewer).toBe('codex');
  expect(claude.calls.length + gemini.calls.length).toBe(0);
});

it('bounds worker prompt size while preserving project rules, task and direct handoff', () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, 'AGENTS.md'), 'use named exports');
  writeFileSync(join(cwd, 'README.md'), 'long project description '.repeat(1000));
  const prompt = (compact: boolean) =>
    taskPrompt({
      plan,
      task: plan.tasks[2],
      agent: 'claude',
      compact,
      projectContext: readProjectContext(cwd, compact ? 2800 : undefined),
      deps: [{ task: plan.tasks[0], agent: 'claude', text: 'contract-A\n' + 'details '.repeat(400) }],
    });
  const short = prompt(true),
    full = prompt(false);
  expect(short).toContain('use named exports');
  expect(short).toContain('contract-A');
  expect(short).toContain('deliver c');
  expect(short.length).toBeLessThan(full.length / 3);
});
