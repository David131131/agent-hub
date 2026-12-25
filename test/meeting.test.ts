import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema, Hub, type MeetingEvent } from '../src/core/index.js';
import { MockAdapter, makeRepo, tempDir } from './helpers.js';

// The mock team must not inherit the desktop account switches, quota or usage ledger.
beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => vi.unstubAllEnvs());

describe('Kickoff meeting (chatWithMeeting)', () => {
  it('skips meeting when the lead only asks clarifying questions', async () => {
    const repo = makeRepo();
    const claude = new MockAdapter('claude', () => ({
      sessionId: 'S1',
      structured: { reply: '你想用什么技术栈？', plan: null },
    }));
    const codex = new MockAdapter('codex', () => {
      throw new Error('codex should not be called');
    });
    const gemini = new MockAdapter('gemini', () => {
      throw new Error('gemini should not be called');
    });
    const hub = await Hub.open(repo, { adapters: { claude, codex, gemini }, config: ConfigSchema.parse({}) });
    const res = await hub.chatWithMeeting('帮我做个东西', { meeting: true });
    expect(res.meeting).toBeNull();
    expect(res.turn.plan).toBeNull();
    expect(codex.calls).toHaveLength(0);
    expect(gemini.calls).toHaveLength(0);
  });

  it('gathers read-only peer input in parallel and lets Claude synthesize the final plan', async () => {
    const repo = makeRepo();
    let claudeCalls = 0;
    const claude = new MockAdapter('claude', (prompt, opts) => {
      claudeCalls++;
      if (claudeCalls === 1) {
        return {
          sessionId: 'S2',
          structured: {
            reply: '初步方案：后端 + 文档 + 前端',
            plan: {
              goal: 'portfolio',
              summary: 'draft',
              tasks: [{ id: 'api', title: 'API', type: 'backend', instructions: 'x', dependsOn: [] }],
            },
          },
        };
      }
      expect(opts.resumeId).toBe('S2');
      expect(prompt).toContain('Codex 建议先定 shared/api.ts');
      expect(prompt).toContain('Gemini 建议补充中英文 README');
      return {
        sessionId: 'S2',
        structured: {
          reply: '会议结束，已整合三方意见',
          plan: {
            goal: 'portfolio',
            summary: 'refined',
            tasks: [
              { id: 'api', title: 'API', type: 'backend', instructions: 'x', dependsOn: [] },
              { id: 'doc', title: 'Docs', type: 'writing', instructions: 'y', dependsOn: [] },
            ],
          },
        },
      };
    });
    const codex = new MockAdapter('codex', (_p, opts) => {
      expect(opts.mode).toBe('readonly');
      return { text: 'Codex 建议先定 shared/api.ts' };
    });
    const gemini = new MockAdapter('gemini', (_p, opts) => {
      expect(opts.mode).toBe('readonly');
      return { text: 'Gemini 建议补充中英文 README' };
    });

    const events: MeetingEvent[] = [];
    const hub = await Hub.open(repo, { adapters: { claude, codex, gemini }, config: ConfigSchema.parse({}) });
    const res = await hub.chatWithMeeting('做一个作品集网站', {
      meeting: true,
      onMeetingEvent: (e) => events.push(e),
    });

    expect(res.meeting).not.toBeNull();
    expect(res.meeting!.entries.map((e) => [e.agent, e.status])).toEqual([
      ['claude', 'ok'],
      ['codex', 'ok'],
      ['gemini', 'ok'],
    ]);
    expect(res.turn.plan!.summary).toBe('refined');
    expect(res.turn.plan!.tasks).toHaveLength(2);
    expect(events.some((e) => e.type === 'meeting-synthesizing')).toBe(true);
    expect(events.at(-1)?.type).toBe('meeting-done');
  });

  it('preserves sessionId when updateRuntime swaps model/effort config', async () => {
    const repo = makeRepo();
    const claude = new MockAdapter('claude', () => ({
      sessionId: 'PERSIST-1',
      structured: { reply: 'ok', plan: null },
    }));
    const adapters = {
      claude,
      codex: new MockAdapter('codex', () => ({ text: '' })),
      gemini: new MockAdapter('gemini', () => ({ text: '' })),
    };
    const hub = await Hub.open(repo, { adapters, config: ConfigSchema.parse({}) });
    await hub.chat('hi');
    expect(hub.lead.sessionId).toBe('PERSIST-1');
    hub.updateRuntime(ConfigSchema.parse({ agents: { claude: { model: 'opus', effort: 'high' } } }), adapters);
    expect(hub.lead.sessionId).toBe('PERSIST-1');
    expect(hub.config.agents.claude.model).toBe('opus');
    expect(hub.config.agents.claude.effort).toBe('high');
  });
});

it('passes the draft tasks to a Codex lead without a resumable session', async () => {
  const cwd = makeRepo();
  const plan = {
    goal: 'demo',
    summary: 'draft',
    tasks: [
      { id: 'api', title: 'API', type: 'backend', instructions: 'Deliver contract v4', dependsOn: [] },
      {
        id: 'ui',
        title: 'UI',
        type: 'frontend',
        instructions: 'consume contract',
        acceptance: 'same field names',
        dependsOn: ['api'],
      },
    ],
  };
  const codex = new MockAdapter('codex', () => ({ structured: { reply: 'draft ready', plan } }));
  const claude = new MockAdapter('claude', () => ({ text: 'agree' }));
  const gemini = new MockAdapter('gemini', () => ({ text: 'agree' }));
  const hub = await Hub.open(cwd, {
    adapters: { codex, claude, gemini },
    config: ConfigSchema.parse({ lead: 'codex' }),
  });
  await hub.chatWithMeeting('make UI', { meeting: true });
  expect(codex.calls).toHaveLength(2);
  const synthesis = codex.calls[1];
  expect(synthesis.opts.resumeId).toBeUndefined();
  expect(synthesis.prompt).toContain('Deliver contract v4');
  expect(synthesis.prompt).toContain('same field names');
  expect(synthesis.prompt).toContain('"dependsOn":["api"]');
});
