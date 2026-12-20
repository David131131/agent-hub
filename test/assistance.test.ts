import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { ConfigSchema, Hub, executePlan, type AgentId, type Plan } from '../src/core/index.js';
import { assistedRun, requestedHelp, type HelpResponse, type Ask } from '../src/core/assistance.js';
import { saveWorkspace } from '../desktop/electron/workspaces.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { AssistanceQueue, type HelpTools } from '../desktop/electron/assistance.js';
import { githubRepo, verifyGitHub } from '../desktop/electron/githubAccess.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { taskNotice } from '../desktop/src/shared/notifications.js';
import { ProjectWorkspace } from '../desktop/src/shared/workspace.js';
import { fakeBin, git, makeRepo, MockAdapter, tempDir } from './helpers.js';
import { delimiter } from 'node:path';

let home: string;
beforeEach(() => {
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const request = (q: object) => 'AGENT_HUB_REQUEST ' + JSON.stringify(q);
const github = { kind: 'github' as const, question: '请登录 GitHub', summary: '检查已通过' };
const choice = { kind: 'choice' as const, question: '选哪个？', options: ['网页', '桌面'], multiple: true };
const tools = (): HelpTools => ({
  login: vi.fn(async () => ({ ok: true, message: 'ok' })),
  verify: vi.fn(async () => ({ login: 'test-user', detail: '已验证仓库权限' })),
  elevate: vi.fn(async () => true),
});
const confirm = async () => 'worktree' as const;
const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  type: 'general' as const,
  dependsOn,
  instructions: 'work on ' + id,
});
const plan: Plan = { goal: 'test', summary: 'test', tasks: [task('first'), task('second'), task('after', ['first'])] };
const wait = (ready: () => unknown) => vi.waitFor(() => expect(ready()).toBeTruthy(), { interval: 25, timeout: 12000 });
const remote = (dir: string) => git(dir, 'remote', 'add', 'origin', 'git@github.com:example/test.git');

it('recognizes structured requests and authentication errors, not arbitrary CLI options or tutorials', () => {
  const report = (text: string) => requestedHelp({ ok: true, text, stderr: '' });
  expect(report(request(choice))).toEqual(choice);
  expect(report(request({ ...choice, url: 'https://untrusted.example' }))?.kind).toBe('manual');
  expect(report('GitHub 登录教程：运行 gh auth login')).toBeUndefined();
  expect(report('GitHub 认证失败，无法推送')?.kind).toBe('github');
  expect(report('单元测试失败')).toBeUndefined();
  expect(report(request({ ...choice, summary: 'password=test123' }))?.summary).toBeUndefined();
  expect(githubRepo('https://github.com/example/test.git')).toBe('example/test');
  expect(githubRepo('https://github.com@other.example/test.git')).toBeUndefined();
  expect(githubRepo('git@github.com:example/test.git\nhttps://github.com/example/other')).toBeUndefined();
  expect(() =>
    validateIpc('hub:respond', ['/test', 'cid', { id: crypto.randomUUID(), action: 'login', cmd: 'bad' }]),
  ).toThrow();
  expect(() =>
    validateIpc('hub:respond', ['/test', 'cid', { id: crypto.randomUUID(), action: 'answer', elevate: true }]),
  ).toThrow();
});

it.each(['claude', 'codex', 'dsh', 'gemini'] as AgentId[])(
  'continues %s in place without spending timeout while idle',
  async (id) => {
    const dir = tempDir();
    const adapter: MockAdapter = new MockAdapter(id, () =>
      adapter.calls.length === 1
        ? { text: request(choice), durationMs: 100, sessionId: 'saved-session' }
        : { text: 'done', durationMs: 50 },
    );
    const result = await assistedRun(
      adapter,
      'work',
      { cwd: dir, mode: 'worker', signal: new AbortController().signal, timeoutMs: 200 },
      { title: 'title' },
      async () => {
        await new Promise((r) => setTimeout(r, 220));
        return { text: '桌面' };
      },
      (p, o) => adapter.run(p, o),
    );
    expect(result.durationMs).toBe(150);
    expect(result.text).toBe('done');
    expect(adapter.calls[1].opts.timeoutMs).toBe(100);
    expect(adapter.calls[1].opts.resumeId).toBe(id === 'codex' ? undefined : 'saved-session');
    expect(adapter.calls[1].prompt).toContain('桌面');
    expect(adapter.calls[1].opts.cwd).toBe(dir);
  },
);

it('rebuilds the prompt and answer only when the original native session expired', async () => {
  const agent: MockAdapter = new MockAdapter('claude', () => {
    if (agent.calls.length === 1) return { text: request(choice), sessionId: 's1' };
    if (agent.calls.length === 2) return { ok: false, error: 'session has expired' };
    return { text: 'done' };
  });
  const result = await assistedRun(
    agent,
    'unique-task',
    { cwd: tempDir(), mode: 'worker', signal: new AbortController().signal },
    { title: 'title' },
    async () => ({ text: 'selected', elevate: true }),
    (p, o) => agent.run(p, o),
  );
  expect(result.text).toBe('done');
  expect(agent.calls[1].prompt).not.toContain('unique-task');
  expect(agent.calls[2].prompt).toContain('unique-task');
  expect(agent.calls[2].prompt).toContain('selected');
  expect(agent.calls[2].opts.resumeId).toBeUndefined();
  expect(agent.calls[1].opts.workerAccess).toBe('full');
  expect(agent.calls[2].opts.workerAccess).not.toBe('full');
});

it('stops a declined request without marking the direct turn as failed or calling the model again', async () => {
  const dir = makeRepo();
  const agent = new MockAdapter('claude', () => ({ text: request(choice) }));
  const sessions = new ProjectSessions(
    () => {},
    (cwd) => Hub.open(cwd, { adapters: { claude: agent } }),
    async () => true,
  );
  const { workspace: w } = await sessions.open(dir);
  const cid = w.state.conversationId;
  await sessions.setPermissionMode(dir, 'full');
  const pending = sessions.direct(dir, 'do work', cid);
  await wait(() => w.state.requests?.length);
  await sessions.respond(dir, cid, { action: 'decline', id: w.state.requests![0].id }, confirm);
  await pending;
  expect(agent.calls).toHaveLength(1);
  expect(w.state.messages.at(-1)?.isError).toBe(false);
  expect(w.state.requests).toEqual([]);
  expect(w.busy).toBe(false);
});

it('holds a direct turn, rejects stale clicks, opens the selected login, retries verification without rerunning the agent and sends one notification', async () => {
  const dir = makeRepo();
  remote(dir);
  const api = tools();
  vi.mocked(api.verify!).mockRejectedValueOnce(new Error('请再试'));
  const alerts: string[] = [];
  const agent: MockAdapter = new MockAdapter('claude', (_, o) =>
    agent.calls.length === 1 ? { text: request(github), sessionId: 'native' } : { text: 'done' },
  );
  const sessions = new ProjectSessions(
    (u) => {
      const n = taskNotice(u);
      if (n) alerts.push(n.title);
    },
    (cwd) => Hub.open(cwd, { adapters: { claude: agent } }),
    async () => true,
    api,
  );
  const { workspace: w } = await sessions.open(dir);
  const cid = w.state.conversationId;
  await sessions.setPermissionMode(dir, 'full');
  const pending = sessions.direct(dir, '推送', cid);
  await wait(() => w.state.requests?.length);
  const card = w.state.requests![0];
  const act = (action: HelpResponse['action']) => sessions.respond(dir, cid, { action, id: card.id }, confirm);
  expect(card.repo).toBe('example/test');
  expect(w.busy).toBe(true);
  expect(w.state.activity).toBe('thinking');
  expect(loadWorkspace(dir)!.requests![0].id).toBe(card.id);
  expect(() => sessions.respond(dir, 'another', { action: 'verify', id: card.id }, confirm)).toThrow();
  await act('switch');
  expect(api.login).toHaveBeenCalledWith(true);
  await act('verify');
  expect(w.state.requests![0].info).toBe('请再试');
  expect(agent.calls).toHaveLength(1);
  const verified = act('verify');
  await expect(act('verify')).rejects.toThrow();
  await verified;
  await pending;
  expect(agent.calls).toHaveLength(2);
  expect(agent.calls[1].opts.resumeId).toBe('native');
  expect(agent.calls[1].prompt).toContain('test-user');
  expect(alerts).toEqual(['需要你协助登录 GitHub']);
  expect(w.state.requests).toEqual([]);
  expect(w.state.messages.at(-1)?.content).toBe('done');
  expect(() => act('verify')).toThrow();
});

it('shares a project login, isolates file answers, rejects secrets, scopes additional permission and cancels on stop', async () => {
  const dir = makeRepo();
  remote(dir);
  const ws = new ProjectWorkspace(
    dir,
    null,
    () => {},
    () => {},
  );
  const api = tools();
  const queue = new AssistanceQueue(ws, api);
  const stop = new AbortController();
  const ask = (id: string, query: Parameters<Ask>[0]['query']) =>
    queue.ask({ taskId: id, agent: 'codex', title: id, query }, stop.signal);
  const a = ask('a', github),
    b = ask('b', github);
  await wait(() => ws.state.requests?.[0]?.participants.length === 2);
  const id = ws.state.requests![0].id;
  expect(ws.state.requests).toHaveLength(1);
  await queue.respond({ id, action: 'verify' });
  expect((await a).text).toEqual((await b).text);
  expect(api.verify).toHaveBeenCalledTimes(1);
  const c = ask('c', { kind: 'input', question: '给我说明' });
  const next = ws.state.requests![0].id;
  await expect(queue.respond({ id: next, action: 'answer', text: 'github_pat_abc123' })).rejects.toThrow();
  await expect(
    queue.respond({ id: next, action: 'answer', file: { name: 'data.txt', text: '字'.repeat(3000) } }),
  ).rejects.toThrow();
  await queue.respond({ id: next, action: 'answer', file: { name: 'notes.txt', text: 'ephemeral-only' } });
  expect((await c).text).toContain('ephemeral-only');
  expect(JSON.stringify(ws.state)).not.toContain('ephemeral-only');
  const d = ask('d', { kind: 'permission', question: '需要运行测试' });
  await queue.respond({ id: ws.state.requests![0].id, action: 'answer' });
  expect((await d).elevate).toBe(true);
  expect(api.elevate).toHaveBeenCalledOnce();
  const last = ask('e', choice);
  const cancelled = expect(last).rejects.toThrow();
  stop.abort();
  await cancelled;
  expect(ws.state.requests).toEqual([]);
});

it('releases a slot even at concurrency one, preserves dependency ordering and picks up the same files', async () => {
  const dir = makeRepo();
  const events: string[] = [];
  let answer!: (v: { text: string }) => void;
  const agent = new MockAdapter('claude', (p, o) => {
    const id = o.resumeId === 's1' ? 'first' : /你的任务：(\w+)/.exec(p)![1];
    events.push(id);
    if (id === 'first' && !o.resumeId) {
      writeFileSync(join(o.cwd, 'partial.txt'), 'progress');
      return { sessionId: 's1', text: request(choice) };
    }
    if (id === 'first') expect(existsSync(join(o.cwd, 'partial.txt'))).toBe(true);
    if (id === 'after') expect(existsSync(join(o.cwd, 'first.txt'))).toBe(true);
    writeFileSync(join(o.cwd, id + '.txt'), 'done');
    return { text: 'complete' };
  });
  const job = executePlan(plan, {
    cwd: dir,
    config: ConfigSchema.parse({ concurrency: 1 }),
    adapters: { claude: agent },
    available: new Set(['claude']),
    signal: new AbortController().signal,
    permissions: {
      mode: 'auto',
      assist: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    },
  });
  await wait(() => events.includes('second'));
  expect(events).toEqual(['first', 'second']);
  answer({ text: 'continue' });
  const run = await job;
  expect(run.ok, JSON.stringify(run.results.map((r) => r.error))).toBe(true);
  expect(events).toEqual(['first', 'second', 'first', 'after']);
  expect(agent.calls[0].opts.cwd).toBe(agent.calls[2].opts.cwd);
}, 25000);

it.runIf(process.platform !== 'win32')(
  'verifies access and compares the already pushed commit through fixed read-only calls to a fake gh',
  async () => {
    const dir = makeRepo();
    remote(dir);
    const sha = git(dir, 'rev-parse', 'HEAD');
    const bin = tempDir();
    fakeBin(
      bin,
      'gh',
      `const args=process.argv.slice(2);
    if(args.slice(0,3).join(' ')!=='api --hostname github.com')process.exit(2);
    console.log(({user:'tester','repos/example/test':'true','repos/example/test/commits/main':'${sha}'})[args[3]]||'bad')`,
    );
    vi.stubEnv('PATH', bin + delimiter + process.env.PATH);
    const result = await verifyGitHub(dir, 'example/test', new AbortController().signal);
    expect(result.login).toBe('tester');
    expect(result.detail).toContain('不要重复推送');
    await expect(verifyGitHub(dir, 'other/project', new AbortController().signal)).rejects.toThrow('改变');
  },
);

it('resumes a crashed wave using its pending worktree, reopens the question and never reruns its completed sibling', async () => {
  const dir = makeRepo();
  const agent = new MockAdapter('claude', (prompt, o) => {
    if (o.mode === 'readonly') return { structured: { reply: 'plan', plan } };
    const id = o.resumeId === 'saved-worker-session' ? 'first' : /你的任务：(\w+)/.exec(prompt)![1];
    if (id === 'first' && !o.resumeId) {
      writeFileSync(join(o.cwd, 'partial.txt'), 'saved before interruption');
      return { text: request(choice), sessionId: 'saved-worker-session' };
    }
    if (id === 'first') {
      expect(o.resumeId).toBe('saved-worker-session');
      expect(readFileSync(join(o.cwd, 'partial.txt'), 'utf8')).toBe('saved before interruption');
      expect(prompt).toContain('桌面');
    }
    writeFileSync(join(o.cwd, id + '.txt'), 'done');
    return { text: 'done' };
  });
  const factory = (cwd: string) => Hub.open(cwd, { adapters: { claude: agent } });
  const old = new ProjectSessions(() => {}, factory);
  const { workspace: w } = await old.open(dir);
  await old.chat(dir, 'do the work');
  const job = old.execute(dir, w.state.messages.at(-1)!.id, undefined, confirm);
  await wait(() => w.state.requests?.length);
  const run = join(home, 'runs', w.state.runId!);
  const checkpoint = join(run, 'checkpoint.json');
  const read = () => JSON.parse(readFileSync(checkpoint, 'utf8'));
  await wait(() => read().jobs?.second?.ready);
  const snapshot = read(),
    chat = loadWorkspace(dir)!;
  old.action(dir, { type: 'stop', jobId: w.state.jobId! });
  await job;
  // Simulate the files at the instant the host died; leave both worktrees on disk.
  renameSync(join(run, 'result.json'), join(run, 'stopped-fixture.json'));
  writeFileSync(checkpoint, JSON.stringify({ ...snapshot, pid: 2147483647 }));
  saveWorkspace(dir, chat);
  const restarted = new ProjectSessions(() => {}, factory);
  const { workspace: next } = await restarted.open(dir);
  const original = next.state.requests![0];
  expect(original.phase).toBe('interrupted');
  const act = (r: HelpResponse) => restarted.respond(dir, next.state.conversationId, r, confirm);
  const work = act({ action: 'resume', id: original.id });
  await wait(() => next.state.requests?.some((r) => r.phase === 'waiting'));
  await act({ action: 'answer', id: next.state.requests![0].id, selection: [1] });
  await work;
  expect(next.state.delivery?.outcome, JSON.stringify(next.state.liveTasks.map((t) => t.error))).toBe('pending');
  expect(agent.calls.filter((c) => c.prompt.includes('你的任务：second「'))).toHaveLength(1);
  expect(next.state.requests).toHaveLength(0);
}, 30000);

it('can restore a direct question without persisting full access or replaying the initial action', async () => {
  const dir = makeRepo();
  const agent: MockAdapter = new MockAdapter('claude', () =>
    agent.calls.length === 1 ? { text: request(choice) } : { text: 'done' },
  );
  const create = () =>
    new ProjectSessions(
      () => {},
      (d) => Hub.open(d, { adapters: { claude: agent } }),
      async () => true,
    );
  const a = create();
  const { workspace: w } = await a.open(dir);
  const cid = w.state.conversationId;
  await a.setPermissionMode(dir, 'full');
  const job = a.direct(dir, 'continue', cid);
  await wait(() => w.state.requests?.length);
  const saved = loadWorkspace(dir)!;
  a.action(dir, { type: 'stop', jobId: w.state.jobId! });
  await job;
  saveWorkspace(dir, saved);
  const b = create();
  const { workspace: n } = await b.open(dir);
  const resume = () => b.respond(dir, cid, { action: 'resume', id: saved.requests![0].id }, confirm);
  expect(resume).toThrow('完全访问');
  await b.setPermissionMode(dir, 'full');
  const work = resume();
  await wait(() => n.state.requests?.[0]?.phase === 'waiting');
  expect(agent.calls).toHaveLength(1);
  await b.respond(dir, cid, { action: 'answer', selection: [0], id: n.state.requests![0].id }, confirm);
  await work;
  expect(agent.calls).toHaveLength(2);
  expect(n.state.requests).toHaveLength(0);
  expect(n.state.messages.filter((m) => m.role === 'user')).toHaveLength(1);
});

it('handles a planning question before dispatch without granting any worker privileges', async () => {
  const dir = makeRepo();
  const agent: MockAdapter = new MockAdapter('claude', () =>
    agent.calls.length === 1
      ? { structured: { reply: request(choice), plan: null }, sessionId: 'session-1' }
      : { structured: { reply: 'plan', plan }, sessionId: 'session-1' },
  );
  const sessions = new ProjectSessions(
    () => {},
    (d) => Hub.open(d, { adapters: { claude: agent } }),
  );
  const { workspace: w } = await sessions.open(dir);
  const job = sessions.chat(dir, 'plan');
  await wait(() => w.state.requests?.length);
  const card = w.state.requests![0];
  expect(card.planning).toBe(true);
  await sessions.respond(dir, w.state.conversationId, { id: card.id, action: 'answer', selection: [0, 1] }, confirm);
  await job;
  expect(agent.calls[1].prompt).toContain('桌面');
  expect(agent.calls[1].opts.mode).toBe('readonly');
  expect(w.state.messages.at(-1)?.plan?.tasks).toHaveLength(3);
  expect(w.state.notice).toBe('待确认');
});

it.each(['snapshot', 'in-place'] as const)(
  'restores a waiting %s request only against the matching original project',
  async (mode) => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'local.txt'), 'keep');
    const agent: MockAdapter = new MockAdapter('claude', (p, o) => {
      if (o.mode === 'readonly') return { structured: { reply: 'go', plan: { ...plan, tasks: [task('only')] } } };
      if (!o.resumeId) {
        writeFileSync(join(o.cwd, 'partial.txt'), 'part');
        return { text: request(choice), sessionId: 'old-session' };
      }
      expect(readFileSync(join(o.cwd, 'partial.txt'), 'utf8')).toBe('part');
      writeFileSync(join(o.cwd, 'done.txt'), 'done');
      return { text: 'finished' };
    });
    const make = () =>
      new ProjectSessions(
        () => {},
        (cwd) => Hub.open(cwd, { adapters: { claude: agent } }),
      );
    const first = make();
    const { workspace: w } = await first.open(dir);
    await first.chat(dir, 'go');
    const start = first.execute(dir, w.state.messages.at(-1)!.id, undefined, async () => mode);
    await wait(() => w.state.requests?.length);
    const original = w.state.requests![0];
    const checkpoint = join(home, 'runs', w.state.runId!, 'checkpoint.json');
    const saved = JSON.parse(readFileSync(checkpoint, 'utf8'));
    // Simulate process death without running the cancellation cleanup.
    writeFileSync(checkpoint, JSON.stringify({ ...saved, pid: 2147483647 }));
    const second = make();
    const { workspace: next } = await second.open(dir);
    const act = (r: HelpResponse) => second.respond(dir, next.state.conversationId, r, async () => mode);
    const resumed = act({ id: original.id, action: 'resume' });
    try {
      await wait(() => next.state.requests?.some((r) => r.phase === 'waiting') || !!next.state.delivery);
      expect(next.state.requests?.[0]?.phase, next.state.delivery?.error).toBe('waiting');
      await act({ id: next.state.requests![0].id, action: 'answer', selection: [0] });
      await resumed;
      expect(next.state.delivery?.outcome, next.state.delivery?.error).toBe(
        mode === 'snapshot' ? 'pending' : 'completed',
      );
      expect(existsSync(join(dir, 'done.txt'))).toBe(mode === 'in-place');
      expect(readFileSync(join(dir, 'local.txt'), 'utf8')).toBe('keep');
    } finally {
      first.stopAll();
      second.stopAll();
      await start;
    }
  },
  30000,
);
