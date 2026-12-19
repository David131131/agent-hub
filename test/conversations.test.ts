import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { trashWorkspace, conversationArchive, loadWorkspace, saveWorkspace } from '../desktop/electron/workspaces.js';
import { ProjectWorkspace } from '../desktop/src/shared/workspace.js';
import type { PersistedWorkspace } from '../desktop/src/shared/types.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

function setup() {
  const a = tempDir(),
    b = tempDir();
  const claude = new MockAdapter('claude', (p, opts) => ({
    sessionId: opts.resumeId ?? 'session-' + p,
    structured: {
      reply: '收到 ' + p,
      plan:
        p === '接口'
          ? {
              goal: 'API',
              summary: '契约',
              tasks: [{ id: 'api', type: 'backend', title: '返回 JSON', instructions: 'user_id', dependsOn: [] }],
            }
          : null,
    },
    costUsd: p === '接口' ? 13 : 22,
  }));
  const adapters = {
    claude,
    codex: new MockAdapter('codex', () => ({})),
    gemini: new MockAdapter('gemini', () => ({})),
  };
  const create = () =>
    new ProjectSessions(
      () => {},
      (dir) => Hub.open(dir, { adapters }),
    );
  return { a, b, create, sessions: create(), claude };
}

const legacy = (): PersistedWorkspace => ({
  messages: [{ id: 'first', role: 'user', content: '旧项目说明', timestamp: '2026-12-01T00:00:00Z' }],
  lead: {
    sessionId: 'old-session',
    activeAgent: 'claude',
    totalCostUsd: 3,
    history: [{ role: 'user', text: '旧项目说明' }],
  },
  meetingEnabled: false,
  runId: 'history-run',
  runMode: 'worktree',
  runWarnings: ['旧看板'],
  liveTasks: [],
  lastReview: '旧总结',
});

describe('project conversations', () => {
  it('isolates live Lead state, restores pending approvals and continues the right session after restart', async () => {
    const { a, create, sessions, claude } = setup();
    const { workspace: w, hub } = await sessions.open(a);
    const first = w.state.conversationId;
    sessions.action(a, { type: 'toggle-meeting' });
    await sessions.chat(a, '接口');
    const messageId = w.state.messages.at(-1)!.id;
    sessions.action(a, { type: 'assign', messageId, taskId: 'api', agent: 'gemini' });
    sessions.action(a, { type: 'adaptive', messageId, enabled: true });
    sessions.action(a, { type: 'rename-conversation', from: first, title: '  发布接口   V2  ' });
    sessions.action(a, { type: 'reset', from: first });
    const second = w.state.conversationId;
    expect(second).not.toBe(first);
    expect(w.state.messages).toEqual([]);
    expect(w.state.meetingEnabled).toBe(true);
    expect(hub?.lead.sessionId).toBeUndefined();
    expect(() => w.pendingPlan(messageId)).toThrow();
    sessions.action(a, { type: 'toggle-meeting' });
    await sessions.chat(a, '排版');
    expect(claude.calls.at(-1)!.opts.resumeId).toBeUndefined();
    const rows = await sessions.conversations(a, '');
    expect(rows.map((r) => r.id)).toEqual([second, first]);
    expect(rows[1]).toMatchObject({ title: '发布接口 V2', pending: 1 });
    expect(JSON.stringify(rows)).not.toContain('session-');
    expect((await sessions.conversations(a, 'USER_ID'))[0].matchId).toBe(messageId);
    expect((await sessions.conversations(a, 'v2'))[0].id).toBe(first);
    expect(await sessions.conversations(a, '无结果')).toEqual([]);
    const fresh = create();
    const restored = await fresh.open(a);
    expect(restored.workspace.state.conversationId).toBe(second);
    fresh.action(a, { type: 'switch-conversation', from: second, id: first });
    expect(restored.workspace.state.messages.at(-1)).toMatchObject({
      id: messageId,
      overrides: { api: 'gemini' },
      adaptive: true,
      planDecision: 'pending',
    });
    expect(restored.workspace.state.totalCostUsd).toBe(13);
    expect(restored.workspace.state.meetingEnabled).toBe(false);
    expect(restored.hub?.lead.sessionId).toBe('session-接口');
    expect(JSON.stringify(restored.hub?.lead.history)).not.toContain('排版');
    await fresh.chat(a, '继续接口', undefined, first);
    expect(claude.calls.at(-1)!.opts.resumeId).toBe('session-接口');
    fresh.action(a, { type: 'switch-conversation', from: first, id: second });
    await fresh.chat(a, '继续排版', undefined, second);
    expect(claude.calls.at(-1)!.opts.resumeId).toBe('session-排版');
    expect((await fresh.conversations(a, '继续接口'))[0].id).toBe(first);
    expect(await fresh.conversations(a, '')).toHaveLength(2);
    expect(JSON.stringify(fresh.states)).not.toContain('继续接口');
  });

  it('adopts an existing 0.2.4 workspace without losing its board, messages or Lead, including offline access', async () => {
    const { a, create } = setup();
    saveWorkspace(a, legacy());
    const offline = new ProjectSessions(
      () => {},
      async () => {
        throw new Error('offline');
      },
    );
    const { workspace: w } = await offline.open(a);
    const first = w.state.conversationId;
    expect(w.state.runId).toBe('history-run');
    offline.action(a, { type: 'reset' });
    expect(w.state.runId).toBeNull();
    expect(w.state.lastReview).toBeUndefined();
    offline.action(a, { type: 'switch-conversation', from: w.state.conversationId, id: first });
    expect(w.state.runWarnings).toEqual(['旧看板']);
    expect(w.state.lastReview).toBe('旧总结');
    const { hub } = await create().open(a);
    expect(hub?.lead.sessionId).toBe('old-session');
    expect(hub?.lead.history[0].text).toBe('旧项目说明');
  });

  it('rejects stale actions, cross-project access, unknown ids and switches while busy', async () => {
    const { a, b, sessions, claude } = setup();
    const { workspace: w } = await sessions.open(a);
    const { workspace: other } = await sessions.open(b);
    const first = w.state.conversationId;
    const pending = sessions.chat(a, '保留');
    expect(() => sessions.action(a, { type: 'switch-conversation', from: first, id: 'bad' })).toThrow('等待');
    await pending;
    sessions.action(a, { type: 'reset', from: first });
    const second = w.state.conversationId;
    expect(() => sessions.action(a, { type: 'reset', from: first })).toThrow('已改变');
    expect(() => sessions.action(a, { type: 'rename-conversation', from: second, title: ' ' })).toThrow('标题');
    const count = claude.calls.length;
    expect(() => sessions.chat(a, 'late', undefined, first)).toThrow('已改变');
    expect(claude.calls).toHaveLength(count);
    expect(() =>
      sessions.action(b, { type: 'switch-conversation', from: other.state.conversationId, id: first }),
    ).toThrow();
    expect(() => sessions.action(a, { type: 'switch-conversation', from: second, id: '../x' })).toThrow();
    expect(await sessions.conversations(b, '保留')).toEqual([]);
    expect(w.state.conversationId).toBe(second);
    sessions.action(a, { type: 'reset', from: second });
    expect(w.state.conversationId).toBe(second);
  });

  it('restores Codex transcript context without sending other conversations to the model', async () => {
    const dir = tempDir();
    const saved = legacy();
    saved.lead = { activeAgent: 'codex', history: [{ role: 'user', text: '只属于 Codex 的历史' }] };
    saveWorkspace(dir, saved);
    const handler = (p: string) => ({ structured: { reply: p, plan: null } });
    const claude = new MockAdapter('claude', handler);
    const codex = new MockAdapter('codex', handler);
    const adapters = { claude, codex, gemini: new MockAdapter('gemini', handler) };
    const sessions = new ProjectSessions(
      () => {},
      (cwd) => Hub.open(cwd, { adapters }),
    );
    const { workspace: w } = await sessions.open(dir);
    const first = w.state.conversationId;
    sessions.action(dir, { type: 'reset', from: first });
    await sessions.chat(dir, '这个问题属于其他对话');
    expect(claude.calls[0].prompt).not.toContain('只属于 Codex');
    expect(await sessions.conversations(dir, '只属于 Codex')).toEqual([]);
    sessions.action(dir, { type: 'switch-conversation', from: w.state.conversationId, id: first });
    await sessions.chat(dir, '接下来呢？');
    expect(codex.calls[0].prompt).toContain('只属于 Codex 的历史');
    expect(codex.calls[0].prompt).toContain('接下来呢？');
    expect(codex.calls[0].prompt).not.toContain('这个问题属于其他对话');
  });

  it('keeps the current chat and model untouched if archiving or committing a switch fails', () => {
    const dir = tempDir(),
      lead = vi.fn();
    const fail = () => {
      throw new Error('disk full');
    };
    const archive = conversationArchive(dir);
    for (const activeFails of [true, false]) {
      const w = new ProjectWorkspace(
        dir,
        legacy(),
        () => {},
        activeFails ? fail : () => {},
        activeFails ? archive : { ...archive, write: fail },
      );
      const previous = w.state;
      expect(() => w.action({ type: 'reset' }, lead)).toThrow('disk full');
      expect(w.state).toBe(previous);
      expect(lead).not.toHaveBeenCalled();
    }
  });

  it('keeps messages beyond the old 120-message limit and excludes damaged files without hiding other results', async () => {
    const { a, sessions } = setup();
    const old = legacy();
    old.messages.push(
      ...Array.from({ length: 130 }, (_, i) => ({ ...old.messages[0], id: String(i), content: '后续' + i })),
    );
    saveWorkspace(a, old);
    const { workspace: w } = await sessions.open(a);
    const first = w.state.conversationId;
    sessions.action(a, { type: 'reset' });
    const dir = join(process.env.AGENT_HUB_HOME!, 'workspaces');
    const folder = join(
      dir,
      readdirSync(dir).find((f) => f.endsWith('.chats'))!,
    );
    const broken = crypto.randomUUID();
    writeFileSync(join(folder, broken + '.json'), '{');
    const from = w.state.conversationId;
    expect(() => sessions.action(a, { type: 'switch-conversation', from, id: broken })).toThrow('保留');
    expect(w.state.conversationId).toBe(from);
    expect(await sessions.conversations(a, '旧项目说明')).toMatchObject([{ id: first, matchId: 'first', count: 131 }]);
    sessions.action(a, { type: 'switch-conversation', from, id: first });
    expect(w.state.messages).toHaveLength(131);
    const trash = tempDir();
    await trashWorkspace(a, async (path) => renameSync(path, join(trash, basename(path))));
    expect(readdirSync(trash)).toHaveLength(2);
    expect(loadWorkspace(a)).toBeNull();
    expect(readdirSync(dir)).toHaveLength(0);
  });
});
