import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ClaudeAdapter,
  CodexAdapter,
  GeminiAdapter,
  ConfigSchema,
  Hub,
  verify,
  type AgentRunOptions,
  type Plan,
} from '../src/core/index.js';
import { runWorker, type ApprovalRequest } from '../src/core/permissions.js';
import { ProjectSessions, type PermissionDialog } from '../desktop/electron/sessions.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { ProjectWorkspace } from '../desktop/src/shared/workspace.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

const plan: Plan = {
  goal: 'write',
  summary: 'one task',
  tasks: [{ id: 'T1', title: '写入结果', type: 'backend', instructions: 'write output.txt', dependsOn: [] }],
};
const setup = (confirm?: PermissionDialog) => {
  const worker = new MockAdapter('claude', (_, options) => {
    if (options.mode === 'readonly') return { sessionId: 'read-only', structured: { reply: 'plan', plan } };
    options.onOutput?.('Claude · 写入文件\n', 'stdout', 'write');
    writeFileSync(join(options.cwd, 'output.txt'), 'done');
    return { text: 'done', sessionId: 'never-resume' };
  });
  const factory = (dir: string) => Hub.open(dir, { adapters: { claude: worker } });
  return { worker, sessions: new ProjectSessions(() => {}, factory, confirm), factory };
};

it('limits IPC to named presets and keeps direct operations separate from standard chat and workspace updates', () => {
  const dir = tempDir();
  expect(() => validateIpc('hub:setPermissionMode', [dir, 'full'])).not.toThrow();
  expect(() => validateIpc('hub:setPermissionMode', [dir, 'bypassPermissions'])).toThrow();
  expect(() => validateIpc('hub:setPermissionMode', [dir, 'full', true])).toThrow();
  expect(() => validateIpc('hub:workspaceAction', [dir, { type: 'permissions', mode: 'full' }])).toThrow();
  expect(() => validateIpc('hub:direct', [dir, 'check'])).toThrow();
  expect(() => validateIpc('hub:direct', [dir, ' ', 'cid'])).toThrow();
  expect(() => validateIpc('hub:chat', [dir, 'check', undefined, 'cid', undefined, true])).toThrow();
});

it('never restores full access from a workspace or project; remembers ask per project across chats and restarts', async () => {
  const dir = tempDir(),
    other = tempDir();
  writeFileSync(join(dir, '.agent-hub.json'), JSON.stringify({ permissionMode: 'full' }));
  let consent = false;
  const { sessions, factory } = setup(async (_, request) => request.kind === 'full' && consent);
  const { workspace } = await sessions.open(dir);
  const second = await sessions.open(other);
  expect(workspace.state.permissionMode).toBe('auto');
  await sessions.setPermissionMode(dir, 'ask');
  await sessions.setPermissionMode(dir, 'full');
  expect(workspace.state.permissionMode).toBe('ask');
  consent = true;
  await sessions.setPermissionMode(dir, 'full');
  expect(workspace.state.permissionMode).toBe('full');
  sessions.action(dir, { type: 'reset', from: workspace.state.conversationId });
  expect(second.workspace.state.permissionMode).toBe('auto');
  const disk = loadWorkspace(dir)!;
  expect(disk).not.toHaveProperty('permissionMode');
  const forged = { ...disk, askBeforeRun: false, permissionMode: 'full' };
  expect(
    new ProjectWorkspace(
      dir,
      forged,
      () => {},
      () => {},
    ).state.permissionMode,
  ).toBe('auto');
  const restarted = new ProjectSessions(() => {}, factory);
  const reopened = await restarted.open(dir);
  expect(reopened.workspace.state.permissionMode).toBe('ask');
  await restarted.setPermissionMode(dir, 'full');
  expect(reopened.workspace.state.permissionMode).toBe('ask');
  await restarted.setPermissionMode(dir, 'auto');
  expect(loadWorkspace(dir)?.askBeforeRun).toBeUndefined();
});

it('does not apply stale native confirmations', async () => {
  let grant!: (allowed: boolean) => void;
  const { sessions } = setup(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const dir = tempDir();
  const { workspace } = await sessions.open(dir);
  const pending = sessions.setPermissionMode(dir, 'full');
  await sessions.setPermissionMode(dir, 'ask');
  grant(true);
  await expect(pending).rejects.toThrow('状态已改变');
  expect(workspace.state.permissionMode).toBe('ask');
});

it('direct execution is an explicit single local turn with separate CLI context, never a side effect of Enter', async () => {
  const { sessions, worker } = setup(async () => true);
  const dir = tempDir();
  const { workspace, hub } = await sessions.open(dir);
  const cid = workspace.state.conversationId;
  expect(() => sessions.direct(dir, 'write', cid)).toThrow('完全访问');
  await sessions.setPermissionMode(dir, 'full');
  expect(() => sessions.direct(dir, 'write', 'other')).toThrow('对话');
  await sessions.chat(dir, 'plan');
  expect(worker.calls[0].opts.mode).toBe('readonly');
  expect(existsSync(join(dir, 'output.txt'))).toBe(false);
  expect(hub!.lead.sessionId).toBe('read-only');
  const job = sessions.direct(dir, 'write', cid);
  expect(workspace.state.phase).toBe('直接执行 · 写入文件');
  const attempted = sessions.setPermissionMode(dir, 'auto');
  await expect(attempted).rejects.toThrow('运行');
  await job;
  expect(worker.calls[1].opts).toMatchObject({ cwd: dir, mode: 'worker', workerAccess: 'full' });
  expect(worker.calls[1].opts.resumeId).toBeUndefined();
  expect(existsSync(join(dir, 'output.txt'))).toBe(true);
  expect(workspace.state.messages.at(-2)?.direct).toBe(true);
  expect(hub!.lead.sessionId).toBeUndefined();
  await sessions.setPermissionMode(dir, 'ask');
  await sessions.chat(dir, 'continue');
  expect(worker.calls[2].opts.mode).toBe('readonly');
  expect(worker.calls[2].opts.resumeId).toBeUndefined();
  expect(worker.calls[2].prompt).toContain('done');
  expect(() => sessions.direct(dir, 'again', cid)).toThrow('完全访问');
});

it.each(['ask', 'auto', 'full'] as const)(
  'enforces %s on a real plan dispatch including rejected tasks',
  async (mode) => {
    const requests: ApprovalRequest[] = [];
    const { sessions, worker } = setup(async (_, request) => {
      if (request.kind === 'full') return true;
      requests.push(request);
      return false;
    });
    const dir = makeRepo();
    const { workspace } = await sessions.open(dir);
    await sessions.setPermissionMode(dir, mode);
    await sessions.chat(dir, 'plan');
    const id = workspace.state.messages.at(-1)!.id;
    await sessions.execute(dir, id, undefined, async () => 'worktree');
    const dispatched = worker.calls.filter((c) => c.opts.mode === 'worker');
    if (mode === 'ask') {
      expect(requests).toContainEqual(expect.objectContaining({ kind: 'worker', agent: 'claude', title: '写入结果' }));
      expect(dispatched).toHaveLength(0);
      expect(workspace.state.liveTasks[0].error).toContain('拒绝');
    } else {
      expect(requests).toEqual([]);
      expect(dispatched[0]?.opts.workerAccess).toBe(mode);
    }
    expect(worker.calls.filter((c) => c.opts.mode === 'readonly').every((c) => !c.opts.workerAccess)).toBe(true);
  },
);

it('asks again on each invocation, including named members, and cannot run after stop', async () => {
  const adapter = new MockAdapter('codex@api', () => ({ text: 'yes' }));
  const controller = new AbortController();
  const approve = vi.fn(async () => true);
  const run = () =>
    runWorker({ mode: 'ask', approve }, adapter, { title: 'repair', detail: 'fix' }, 'prompt', {
      cwd: tempDir(),
      signal: controller.signal,
    });
  await run();
  expect(adapter.calls[0].opts.workerAccess).toBe('auto');
  approve.mockResolvedValueOnce(false);
  await expect(run()).rejects.toThrow('拒绝');
  approve.mockImplementationOnce(async () => {
    controller.abort();
    return true;
  });
  await expect(run()).rejects.toThrow();
  expect(approve).toHaveBeenCalledTimes(3);
  expect(adapter.calls).toHaveLength(1);
});

it('can decline individual verification commands before the process starts', async () => {
  const dir = tempDir(),
    file = join(tempDir(), 'denied.txt');
  const settings = ConfigSchema.parse({}).verification;
  const commands = [
    {
      name: 'write',
      argv: [process.execPath, '-e', 'require("fs").writeFileSync(' + JSON.stringify(file) + ',"bad")'],
    },
    { name: 'test', argv: [process.execPath, '-e', 'process.exit(0)'] },
  ];
  const report = await verify({
    dir,
    original: dir,
    commands,
    settings,
    progress: () => {},
    permissions: {
      mode: 'ask',
      approve: async (request) => request.kind === 'check' && request.title.includes('test'),
    },
  });
  expect(report.map((c) => c.state)).toEqual(['skipped', 'passed']);
  expect(existsSync(file)).toBe(false);
});

it('applies the desktop presets without leaking configured flags into approvals, media or read-only work', () => {
  const { agents } = ConfigSchema.parse({});
  const extraArgs = ['--unsafe-custom-arg'];
  const claude = new ClaudeAdapter({
    ...agents.claude,
    workerPermissionMode: 'bypassPermissions',
    allowedTools: ['Bash'],
    extraArgs,
  });
  const codex = new CodexAdapter({ ...agents.codex, workerSandbox: 'danger-full-access', extraArgs });
  const gemini = new GeminiAdapter({ ...agents.gemini, workerArgs: ['--dangerously-skip-permissions'], extraArgs });
  const build = (opts: AgentRunOptions) => [
    claude.buildArgs('p', opts),
    codex.buildArgs('p', opts, { lastMessage: 'm' }),
    gemini.buildArgs('p', opts),
  ];
  const base = { cwd: tempDir(), mode: 'worker' as const };
  const full = build({ ...base, workerAccess: 'full' });
  expect(full[0]).toContain('bypassPermissions');
  expect(full[1]).toContain('danger-full-access');
  expect(full[2]).toContain('--dangerously-skip-permissions');
  expect(full[2]).not.toContain('--sandbox');
  const auto = build({ ...base, workerAccess: 'auto' });
  expect(auto[0]).toContain('auto');
  expect(auto[1]).toContain('workspace-write');
  expect(auto[2]).toEqual(expect.arrayContaining(['--sandbox', '--mode', 'auto']));
  for (const args of [
    auto,
    build({ ...base, mode: 'readonly', workerAccess: 'full' }),
    build({ ...base, isolatedMedia: true, workerAccess: 'full' }),
  ]) {
    expect(args.flat().join(' ')).not.toMatch(
      /bypassPermissions|danger-full-access|skip-permissions|Bash|unsafe-custom-arg/,
    );
  }
  expect(build(base).every((args) => args.includes(extraArgs[0]))).toBe(true);
});
