import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssistanceQueue, type HelpTools } from '../desktop/electron/assistance.js';
import { GitHubCheckError } from '../desktop/electron/githubAccess.js';
import { describeConversation } from '../desktop/src/shared/conversations.js';
import { notificationIsCurrent, notificationKey, taskNotice } from '../desktop/src/shared/notifications.js';
import { ProjectWorkspace } from '../desktop/src/shared/workspace.js';
import { loadWorkspace, saveWorkspace } from '../desktop/electron/workspaces.js';
import { requestedHelp, responseSchema, type HelpResponse, type Question } from '../src/core/assistance.js';
import { git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const github: Question = { kind: 'github', question: '请验证账号' };
const choice: Question = {
  kind: 'choice',
  question: '部署到哪里？',
  options: ['测试环境', '本地'],
  reason: '决定域名',
  completed: '已编译',
  nextStep: '准备部署',
};
const verified = { login: 'demo', detail: '有写入权限' };
const create = (withRepo = true) => {
  const dir = makeRepo();
  if (withRepo) git(dir, 'remote', 'add', 'origin', 'https://github.com/example/project.git');
  const notices: NonNullable<ReturnType<typeof taskNotice>>[] = [];
  const ws = new ProjectWorkspace(
    dir,
    null,
    (u) => {
      const n = taskNotice(u);
      if (n) notices.push(n);
    },
    (s) => saveWorkspace(dir, s),
  );
  const verify = vi.fn<NonNullable<HelpTools['verify']>>().mockResolvedValue(verified);
  const q = new AssistanceQueue(ws, {
    verify,
    login: async () => ({ ok: true, message: '' }),
    elevate: async () => false,
  });
  const controller = new AbortController();
  const ask = (taskId: string, query = github) =>
    q.ask({ agent: 'codex', taskId, title: taskId, query }, controller.signal);
  const act = (action: HelpResponse['action']) => q.respond({ id: ws.state.requests![0].id, action });
  return { ws, verify, q, controller, ask, act, dir, notices };
};
async function ready(ws: ProjectWorkspace) {
  await vi.waitFor(() => expect(ws.state.requests).toHaveLength(1));
}

it('accepts optional context and older requests, rejects credentials and unrecognized actions', () => {
  const report = (v: object) => requestedHelp({ ok: true, text: 'AGENT_HUB_REQUEST ' + JSON.stringify(v), stderr: '' });
  expect(report(choice)).toEqual(choice);
  expect(report(github)).toEqual(github);
  expect(report({ ...choice, completed: 'token: github_pat_hidden' })).not.toHaveProperty('completed');
  for (const action of ['watch', 'unwatch', 'dismissAll'])
    expect(responseSchema.safeParse({ action, id: crypto.randomUUID() }).success).toBe(true);
  expect(responseSchema.safeParse({ action: 'watch', id: crypto.randomUUID(), command: 'echo bad' }).success).toBe(
    false,
  );
});

it('waits for explicit opt-in, backs off on auth failure and resolves only once', async () => {
  const { ask, act, ws, verify, notices, dir } = create();
  const answer = ask('build');
  await ready(ws);
  verify.mockRejectedValueOnce(new GitHubCheckError('authentication', '请先登录'));
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(10000);
  expect(verify).not.toHaveBeenCalled();
  await act('watch');
  await act('watch');
  await vi.advanceTimersByTimeAsync(3000);
  expect(ws.state.requests?.[0].verification).toMatchObject({
    status: 'failed',
    retryable: true,
    code: 'authentication',
  });
  expect(loadWorkspace(dir)!.requests?.[0].autoVerify).toBeUndefined();
  await vi.advanceTimersByTimeAsync(6200);
  expect((await answer).text).toContain('demo');
  expect(verify).toHaveBeenCalledTimes(2);
  expect(notices).toHaveLength(1);
  expect(ws.state.messages.at(-1)?.assistance).toMatchObject({ kind: 'github', outcome: 'answered' });
  expect(vi.getTimerCount()).toBe(0);
});

it('unwatch cancels an in-flight check and ignores its late success', async () => {
  const { ask, act, ws, verify } = create();
  const answer = ask('build');
  await ready(ws);
  vi.useFakeTimers();
  let done!: (v: typeof verified) => void;
  verify.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  await act('watch');
  await vi.advanceTimersByTimeAsync(3000);
  const sig = verify.mock.calls[0][2];
  expect(ws.state.requests![0].phase).toBe('checking');
  await act('unwatch');
  expect(sig.aborted).toBe(true);
  done(verified);
  await vi.advanceTimersByTimeAsync(600000);
  expect(ws.state.requests![0]).toMatchObject({ phase: 'waiting', autoVerify: false });
  expect(verify).toHaveBeenCalledOnce();
  const skip = act('skip');
  await vi.advanceTimersByTimeAsync(200);
  await skip;
  expect((await answer).text).toContain('跳过');
  expect(ws.state.messages[0].assistance?.outcome).toBe('skipped');
});

it('never auto-resumes on account-only success or after a change of remote', async () => {
  for (const repo of [false, true]) {
    const { ask, act, ws, verify, controller } = create(repo);
    const answer = ask('build');
    await ready(ws);
    vi.useFakeTimers();
    if (repo) verify.mockRejectedValueOnce(new GitHubCheckError('remote_changed', '目标改变', false));
    await act('watch');
    await vi.advanceTimersByTimeAsync(900000);
    expect(verify).toHaveBeenCalledOnce();
    expect(ws.state.requests![0]).toMatchObject({
      phase: 'waiting',
      autoVerify: false,
      verification: { status: repo ? 'failed' : 'verified' },
    });
    const rejected = expect(answer).rejects.toThrow();
    controller.abort();
    await rejected;
    expect(ws.state.messages[0].assistance?.outcome).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  }
});

it('expires verification and stops polling on task cancellation', async () => {
  const { ask, act, ws, verify, controller } = create();
  const answer = ask('build');
  await ready(ws);
  vi.useFakeTimers();
  verify.mockRejectedValue(new GitHubCheckError('network', '稍后重试'));
  await act('watch');
  await vi.advanceTimersByTimeAsync(601000);
  expect(ws.state.requests![0]).toMatchObject({ autoVerify: false, verification: { code: 'expired' } });
  expect(verify.mock.calls.length).toBeLessThan(26);
  await act('watch');
  const n = verify.mock.calls.length;
  const rejected = expect(answer).rejects.toThrow();
  controller.abort();
  await rejected;
  await vi.advanceTimersByTimeAsync(60000);
  expect(verify).toHaveBeenCalledTimes(n);
});
it('targets each request, keeps archives separate, and stores summaries without private text', async () => {
  const { ask, ws, notices, dir, q } = create();
  const a = ask('a', choice),
    b = ask('b', { kind: 'input', question: '请补充资料' });
  const [first, second] = ws.state.requests!;
  expect(notices.map((n) => n.target.requestId)).toEqual([first.id, second.id]);
  expect(notificationKey(notices[0].target)).not.toBe(notificationKey(notices[1].target));
  expect(describeConversation(ws.state, '')?.pendingAssistance).toBe(2);
  expect(describeConversation(loadWorkspace(dir)!, '')?.interruptedAssistance).toBe(2);
  await q.respond({
    id: second.id,
    action: 'answer',
    text: 'not-for-history',
    file: { name: 'data.txt', text: 'private-file-contents' },
  });
  expect((await b).text).toContain('not-for-history');
  expect(notificationIsCurrent(notices[1].target, ws.state)).toBe(false);
  expect(notificationIsCurrent(notices[0].target, ws.state)).toBe(true);
  await q.respond({ id: first.id, action: 'answer', selection: [1] });
  await a;
  const data = loadWorkspace(dir)!;
  expect(JSON.stringify(data)).not.toMatch(/not-for-history|private-file-contents/);
  expect(data.messages.at(-1)?.assistance).toMatchObject({
    decision: '已选择 本地',
    outcome: 'answered',
    requestId: first.id,
  });
  expect(describeConversation(data, '已收到答复')?.matchId).toEqual(data.messages.at(-1)?.id);
});

it('pauses automatic verification while switching accounts and requires a new confirmation', async () => {
  const { ws, verify, ask, act, controller } = create();
  const answer = ask('switch');
  await ready(ws);
  vi.useFakeTimers();
  await act('watch');
  await act('switch');
  await vi.advanceTimersByTimeAsync(12000);
  expect(verify).not.toHaveBeenCalled();
  expect(ws.state.requests![0].autoVerify).toBe(false);
  const stopped = expect(answer).rejects.toThrow();
  controller.abort();
  await stopped;
});
