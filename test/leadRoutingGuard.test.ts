import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideRoute, type RouteInput } from '../desktop/electron/leadRouting.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { goalTotals } from '../desktop/electron/strategy.js';
import { targets } from '../desktop/electron/workSessions/worker.js';
import { Hub } from '../src/core/hub.js';
import { saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { MockAdapter, tempDir } from './helpers.js';

const team: Omit<RouteInput, 'text'> = {
  mode: 'smart',
  enabled: ['claude', 'codex', 'gemini', 'qwen', 'doubao', 'lmstudio'],
  workers: ['claude', 'codex', 'gemini'],
  preferred: 'claude',
  first: true,
  hasReadme: true,
};

describe('local Lead recommendations', () => {
  it.each([
    '不要让 Codex 修改 src/App.tsx',
    '不要使用 Gemini，修改 App.tsx',
    '只读，检查 App.tsx 里修改按钮的代码',
    '不用写代码，告诉我如何修改 App.tsx',
    'Do not modify App.tsx. Tell me what to change.',
  ])('does not turn a restriction or question into a local assignment: %s', text => {
    expect(decideRoute({ ...team, text }).level).not.toBe('local');
  });

  it.each(['Qwen', '豆包', 'LM Studio', 'Orion', '@missing'])(
    'does not silently substitute a worker for %s',
    name => {
      const text = '请让 ' + name + ' 修改 src/App.tsx';
      expect(decideRoute({ ...team, text }).level).not.toBe('local');
    },
  );

  it.each(['codex@A', 'codex@UI'] as const)('does not infer %s from a filename or UI terminology', alias => {
    const enabled: RouteInput['enabled'] = [alias, 'claude'];
    const route = decideRoute({ ...team, enabled, workers: enabled, text: '请修改 App.tsx 里的 UI 样式' });
    expect(route.reason).not.toBe('specified');
    expect(route.member).not.toBe(alias);
  });

  it('still honors an explicit available native recipient', () => {
    const text = '请让 Codex 修改 src/App.tsx';
    expect(decideRoute({ ...team, text })).toMatchObject({ level: 'local', reason: 'specified', member: 'codex' });
  });
});

describe('Lead planning through the desktop session', () => {
  let home: string, dir: string, projects: ProjectSessions, cid: string;
  beforeEach(() => {
    home = tempDir();
    dir = tempDir();
    vi.stubEnv('AGENT_HUB_HOME', home);
  });

  async function openWithRestrictedWorkers() {
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      lead: 'codex', enabledAgents: ['codex', 'claude', 'dsh'], review: false,
      agents: { codex: { workerSandbox: 'read-only' } },
    }));
    const answer = () => ({ text: JSON.stringify({ reply: '请核对成员', plan: null }) });
    const codex = new MockAdapter('codex', answer, { version: 'codex-cli 0.179.0' });
    const dsh = new MockAdapter('dsh', answer, { version: '0.1.1-rc.2' });
    const claude = new MockAdapter('claude', answer);
    projects = new ProjectSessions(() => {}, path => Hub.open(path, { adapters: { codex, claude, dsh } }));
    await projects.open(dir);
    cid = projects.states[0].conversationId;
    const available = targets(projects, dir, cid).filter(t => !t.member.blocked).map(t => t.member.id);
    expect(available).toEqual(['claude']);
    return claude;
  }

  afterEach(() => {
    projects?.stopAll();
    vi.unstubAllEnvs();
    for (const path of [home, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });

  it.each(['Codex', 'DSH'])('rejects unavailable worker capabilities for %s even with successful detection', async name => {
    const claude = await openWithRestrictedWorkers();
    await projects.chat(dir, '请让 ' + name + ' 修改 App.tsx', undefined, cid);
    const reply = projects.states[0].messages.at(-1)!;
    expect(reply.leadRoute?.level).not.toBe('local');
    expect(reply.plan).toBeUndefined();
    expect(claude.calls).toHaveLength(0);
  });

  it('selects an eligible worker for an unassigned edit instead of the read-only Lead', async () => {
    await openWithRestrictedWorkers();
    await projects.chat(dir, '修改 App.tsx 里的按钮颜色', undefined, cid);
    expect(projects.states[0].messages.at(-1)?.leadRoute).toMatchObject({ level: 'local', member: 'claude' });
    expect((await usageReport(dir)).records).toHaveLength(0);
  });

  it('keeps a single pending plan and one demand after failed deep planning and a successful retry', async () => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ lead: 'claude', enabledAgents: ['claude'], review: false }));
    const text = '修改 App.tsx 里的按钮颜色';
    const plan = {
      goal: text, summary: '',
      tasks: [{ id: 'x', title: '调整颜色', type: 'frontend', instructions: text, dependsOn: [], agent: 'claude' }],
    };
    const claude: MockAdapter = new MockAdapter('claude', () => claude.calls.length === 1
      ? { ok: false, exitCode: 1, error: 'planning failed', tokens: 45 }
      : { text: JSON.stringify({ reply: '已重新规划', plan }), tokens: 105 });
    projects = new ProjectSessions(() => {}, path => Hub.open(path, { adapters: { claude } }));
    await projects.open(dir);
    cid = projects.states[0].conversationId;
    const submit = () => projects.chat(dir, text, undefined, cid);
    await submit();
    const original = projects.states[0].messages.at(-1)!;
    expect(original.leadRoute?.level).toBe('local');
    expect(original.demandId).toBeTruthy();
    expect(claude.calls).toHaveLength(0);
    saveUsageSettings(dir, { mode: 'balanced', leadMode: 'deep', dailyLimit: 0 });
    await submit();
    expect(projects.states[0].messages.at(-1)).toMatchObject({
      isError: true, demandId: original.demandId, planningUsage: { calls: 1, failedCalls: 1, tokens: 45 },
    });
    await submit();
    expect(claude.calls).toHaveLength(2);
    const messages = projects.states[0].messages;
    const latest = messages.at(-1)!;
    expect(latest).toMatchObject({ planDecision: 'pending', demandId: original.demandId, plan: { goal: text } });
    expect(messages.filter(m => m.planDecision === 'pending').map(m => m.id)).toEqual([latest.id]);
    const { records } = await usageReport(dir);
    expect(goalTotals(records, '', latest.demandId)).toMatchObject({
      calls: 2, planningCalls: 2, failedCalls: 1, planningTokens: 150, tokens: 150,
    });
  });
});
