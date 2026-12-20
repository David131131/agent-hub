import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ConfigSchema, Hub, executePlan, normalizePlan, type AdapterMap, type HubEvent } from '../src/core/index.js';
import { MockAdapter, git, makeRepo, tempDir } from './helpers.js';

beforeAll(() => {
  process.env.AGENT_HUB_HOME = tempDir('agent-hub-home-');
});

const config = ConfigSchema.parse({ review: false });
const all = new Set(['claude', 'codex', 'gemini'] as const);

/** Each mock writes a file named after its task id, so we can see where work landed. */
function writerAdapters(extra?: Partial<AdapterMap>): AdapterMap {
  const writer = (id: 'claude' | 'codex' | 'gemini') =>
    new MockAdapter(id, (prompt, opts) => {
      const taskId = /你的任务：(\S+)「/.exec(prompt)![1]!;
      writeFileSync(join(opts.cwd, `${taskId}.txt`), `${id} did ${taskId}\n`);
      return { text: `做了什么：${taskId}` };
    });
  return { claude: writer('claude'), codex: writer('codex'), gemini: writer('gemini'), ...extra };
}

const plan = normalizePlan({
  goal: 'demo',
  summary: 'demo',
  tasks: [
    { id: 'api', title: 'API', type: 'backend', instructions: 'x', dependsOn: [] },
    { id: 'copy', title: 'Copy', type: 'writing', instructions: 'x', dependsOn: [] },
    { id: 'ui', title: 'UI', type: 'frontend', instructions: 'x', dependsOn: ['api'] },
  ],
}).plan!;

describe('executePlan in a git repo (worktrees)', () => {
  it('runs tasks on the routed agents in isolation and merges everything', async () => {
    const repo = makeRepo();
    const adapters = writerAdapters();
    const events: HubEvent[] = [];
    const run = await executePlan(plan, {
      cwd: repo,
      config,
      adapters,
      available: all,
      onEvent: (e) => events.push(e),
    });

    expect(run.mode).toBe('worktree');
    expect(run.ok).toBe(true);
    expect(run.results.map((r) => [r.task.id, r.agent])).toEqual([
      ['api', 'codex'],
      ['copy', 'gemini'],
      ['ui', 'claude'],
    ]);
    for (const f of ['api.txt', 'copy.txt', 'ui.txt']) expect(existsSync(join(repo, f))).toBe(true);
    expect(readFileSync(join(repo, 'api.txt'), 'utf8')).toBe('codex did api\n');
    expect(run.results.find((r) => r.task.id === 'api')!.filesChanged).toEqual(['api.txt']);

    // Agents never worked in the project folder itself.
    const cwds = Object.values(adapters).flatMap((a) => (a as MockAdapter).calls.map((c) => c.opts.cwd));
    expect(cwds.every((c) => c !== repo)).toBe(true);

    // The dependent task saw the earlier task's report.
    const uiPrompt = (adapters.claude as MockAdapter).calls[0]!.prompt;
    expect(uiPrompt).toContain('做了什么：api');

    // Clean history: no leftover branches, work tree clean, undo point recorded.
    expect(git(repo, 'branch', '--list', 'agent-hub/*')).toBe('');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(run.startSha).toMatch(/^[0-9a-f]{40}$/);
    expect(events.filter((e) => e.type === 'wave-start')).toHaveLength(2);
    const prepared = events.findIndex((e) => e.type === 'task-prepared' && e.taskId === 'api');
    const merged = events.findIndex((e) => e.type === 'merge' && e.taskId === 'api');
    const done = events.findIndex((e) => e.type === 'task-done' && e.result.task.id === 'api');
    expect(prepared).toBeGreaterThan(-1);
    expect(merged).toBeGreaterThan(prepared);
    expect(done).toBeGreaterThan(merged);
  });

  it('skips blocked tasks and preserves failed worktrees while delivering independent work', async () => {
    const repo = makeRepo();
    const adapters = writerAdapters({ codex: new MockAdapter('codex', () => ({ ok: false, error: 'boom' })) });
    const run = await executePlan(plan, { cwd: repo, config, adapters, available: all });
    const byId = Object.fromEntries(run.results.map((r) => [r.task.id, r.status]));
    expect(byId).toEqual({ api: 'failed', copy: 'done', ui: 'skipped' });
    expect(git(repo, 'branch', '--list', 'agent-hub/*')).toContain(run.results[0].keptBranch);
    expect(existsSync(run.results[0].keptWorktree!)).toBe(true);
    expect(run.delivery?.outcome).toBe('partial');
    expect(existsSync(join(repo, 'copy.txt'))).toBe(true);
  });

  it('asks Claude to resolve merge conflicts', async () => {
    const repo = makeRepo();
    const clash = normalizePlan({
      tasks: [
        { id: 'a', title: 'A', type: 'backend', instructions: 'x', dependsOn: [] },
        { id: 'b', title: 'B', type: 'writing', instructions: 'x', dependsOn: [] },
      ],
    }).plan!;
    const sameFile = (id: 'codex' | 'gemini') =>
      new MockAdapter(id, (_p, opts) => {
        writeFileSync(join(opts.cwd, 'README.md'), `# from ${id}\n`);
        return { text: 'ok' };
      });
    const combined = '# from codex\n# from gemini\n';
    const resolver = new MockAdapter('claude', (prompt, opts) => {
      expect(prompt).toContain('README.md');
      writeFileSync(join(opts.cwd, 'README.md'), combined);
      git(opts.cwd, 'add', 'README.md');
      return { text: 'resolved' };
    });
    const run = await executePlan(clash, {
      cwd: repo,
      config,
      adapters: { claude: resolver, codex: sameFile('codex'), gemini: sameFile('gemini') },
      available: all,
    });
    expect(run.ok).toBe(true);
    expect(resolver.calls).toHaveLength(1);
    expect(resolver.calls[0].opts.usageTag?.kind).toBe('conflict');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe(combined);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('keeps the branch when a conflict cannot be resolved', async () => {
    const repo = makeRepo();
    const clash = normalizePlan({
      tasks: [
        { id: 'a', title: 'A', type: 'backend', instructions: 'x', dependsOn: [] },
        { id: 'b', title: 'B', type: 'writing', instructions: 'x', dependsOn: [] },
      ],
    }).plan!;
    const sameFile = (id: 'codex' | 'gemini') =>
      new MockAdapter(id, (_p, opts) => {
        writeFileSync(join(opts.cwd, 'README.md'), `# from ${id}\n`);
        return { text: 'ok' };
      });
    const run = await executePlan(clash, {
      cwd: repo,
      config,
      adapters: {
        claude: new MockAdapter('claude', () => ({ text: 'gave up' })),
        codex: sameFile('codex'),
        gemini: sameFile('gemini'),
      },
      available: all,
    });
    const b = run.results.find((r) => r.task.id === 'b')!;
    expect(b.status).toBe('merge-failed');
    expect(b.keptBranch).toMatch(/^agent-hub\//);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# from codex\n');
  });
});

describe('executePlan outside git', () => {
  it('runs tasks in place, one at a time', async () => {
    const dir = tempDir();
    const events: HubEvent[] = [];
    const run = await executePlan(plan, {
      cwd: dir,
      config,
      adapters: writerAdapters(),
      available: all,
      onEvent: (e) => events.push(e),
    });
    expect(run.mode).toBe('in-place');
    expect(run.ok).toBe(true);
    expect(existsSync(join(dir, 'ui.txt'))).toBe(true);
    expect(events.some((e) => e.type === 'warn')).toBe(true);
  });
});

describe('Hub', () => {
  it('chats with the lead, keeps the session, executes and reviews', async () => {
    const repo = makeRepo();
    let turn = 0;
    const lead = new MockAdapter('claude', (prompt, opts) => {
      turn++;
      if (opts.mode === 'worker') {
        writeFileSync(join(opts.cwd, 'ui.txt'), 'ui\n');
        return { text: 'done' };
      }
      if (turn === 1) return { sessionId: 'S', structured: { reply: '要做什么样的网站？', plan: null } };
      if (turn === 2) {
        expect(opts.resumeId).toBe('S');
        return {
          sessionId: 'S',
          structured: {
            reply: '好的，计划如下',
            plan: {
              goal: 'site',
              summary: 'site',
              tasks: [{ id: 't1', title: 'UI', type: 'frontend', instructions: 'x', dependsOn: [] }],
            },
          },
        };
      }
      expect(prompt).toContain('计划已经执行完毕');
      return { sessionId: 'S', structured: { reply: '全部完成', plan: null } };
    });
    const adapters = writerAdapters({
      claude: lead,
      gemini: new MockAdapter('gemini', (prompt) => {
        if (prompt.includes('执行完毕')) return { text: '## 做了什么\n完成 UI\n## 还没做什么\n无' };
        return { text: 'gemini-ok' };
      }),
    });
    const hub = await Hub.open(repo, { adapters, config: ConfigSchema.parse({}) });

    const t1 = await hub.chat('帮我做个网站');
    expect(t1.plan).toBeNull();
    const t2 = await hub.chat('个人主页');
    expect(t2.plan!.tasks).toHaveLength(1);

    const { run, review, reviewer } = await hub.execute(t2.plan!);
    expect(run.ok).toBe(true);
    expect(reviewer).toBe('gemini');
    expect(review).toContain('做了什么');
  });

  it('flags invalid plans from the lead', async () => {
    const repo = makeRepo();
    const lead = new MockAdapter('claude', () => ({
      structured: {
        reply: 'x',
        plan: {
          goal: 'g',
          summary: 's',
          tasks: [{ id: 't1', title: 'a', type: 'backend', instructions: 'x', dependsOn: ['zz'] }],
        },
      },
    }));
    const hub = await Hub.open(repo, { adapters: writerAdapters({ claude: lead }), config });
    const t = await hub.chat('go');
    expect(t.plan).toBeNull();
    expect(t.planErrors[0]).toMatch(/不存在/);
  });
});

it('keeps later results when a resolver leaves untracked files and abort cannot restore a clean candidate', async () => {
  const cwd = makeRepo();
  const clash = normalizePlan({
    tasks: ['one', 'two', 'three'].map((id) => ({ id, title: id, type: 'backend', agent: 'codex', instructions: 'x' })),
  }).plan!;
  const codex = new MockAdapter('codex', (prompt, o) => {
    const id = /你的任务：(\w+)/.exec(prompt)![1];
    writeFileSync(join(o.cwd, id === 'three' ? 'extra.txt' : 'README.md'), id);
    return { text: 'finished ' + id };
  });
  const claude = new MockAdapter('claude', (_, o) => {
    writeFileSync(join(o.cwd, 'abandoned.txt'), 'partial');
    return { ok: false, error: 'failed' };
  });
  const result = await executePlan(clash, { cwd, config, adapters: writerAdapters({ claude, codex }), available: all });
  expect(result.delivery?.published).toBe(false);
  expect(result.results.map((r) => r.status)).toEqual(['held', 'merge-failed', 'merge-failed']);
  expect(result.results[2]).toMatchObject({ text: 'finished three', filesChanged: ['extra.txt'] });
  expect(existsSync(join(result.results[2].keptWorktree!, 'extra.txt'))).toBe(true);
  expect(git(cwd, 'status', '--porcelain')).toBe('');
}, 15000);
