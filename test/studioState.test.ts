import { describe, expect, it } from 'vitest';
import { AGENT_IDS, type LiveTaskRecord } from '../desktop/src/shared/types.js';
import { MASCOT_REGISTRY } from '../desktop/src/components/pixel/registry.js';
import { pickDialogue } from '../desktop/src/components/pixel/dialogue.js';
import {
  findNewlyCompletedAgents,
  findNewlyStartedAgents,
  studioSlotsForTasks,
} from '../desktop/src/components/pixel/studioState.js';

function makeTask(id: string, agent: LiveTaskRecord['agent'], status: LiveTaskRecord['status'], extra: Partial<LiveTaskRecord> = {}): LiveTaskRecord {
  return {
    task: {
      id,
      title: `Task ${id}`,
      type: 'general',
      instructions: 'do it',
      dependsOn: [],
    },
    waveIndex: 0,
    agent,
    reason: 'routing',
    status,
    output: '',
    filesChanged: [],
    ...extra,
  };
}

describe('PixelBoardStudio state derivation', () => {
  it('groups tasks per agent and seats only running workers behind the desk', () => {
    const tasks: LiveTaskRecord[] = [
      makeTask('api', 'codex', 'running', { startedAt: 1000, lastOutputAt: 4000 }),
      makeTask('test', 'codex', 'queued'),
      makeTask('ui', 'claude', 'queued'),
      makeTask('bio', 'gemini', 'done', { durationMs: 2500 }),
      makeTask('check', 'dsh', 'failed'),
    ];
    const slots = studioSlotsForTasks(tasks, 10_000, (t) => (t.status === 'queued' ? '等待 api' : undefined));
    const byAgent = new Map(slots.map((s) => [s.agent, s]));

    expect(byAgent.get('codex')).toMatchObject({
      status: 'running',
      visualState: 'working',
      seated: true,
      totalTasks: 2,
      activeCount: 1,
      quietSeconds: 6,
    });
    expect(byAgent.get('claude')).toMatchObject({
      status: 'queued',
      visualState: 'idle',
      seated: false,
      waitingText: '等待 api',
    });
    expect(byAgent.get('gemini')).toMatchObject({
      status: 'done',
      visualState: 'done',
      seated: false,
      doneCount: 1,
    });
    expect(byAgent.get('dsh')).toMatchObject({
      status: 'failed',
      visualState: 'error',
      seated: false,
    });
  });

  it('stands agents up when merging and counts parallel active tasks', () => {
    const slots = studioSlotsForTasks([
      makeTask('a', 'codex', 'merging'),
      makeTask('b', 'codex', 'merging'),
    ]);
    expect(slots[0]).toMatchObject({
      status: 'merging',
      visualState: 'merging',
      seated: false,
      activeCount: 2,
    });
  });

  it('never fires celebration bubbles on initial mount of already-finished runs', () => {
    const slots = studioSlotsForTasks([
      makeTask('a', 'claude', 'done'),
      makeTask('b', 'codex', 'done'),
    ]);
    expect(findNewlyCompletedAgents(null, slots)).toEqual([]);
    expect(findNewlyStartedAgents(null, slots)).toEqual([]);
  });

  it('detects live queued -> running and running -> done transitions only', () => {
    const prev = new Map([
      ['claude' as const, 'queued' as const],
      ['codex' as const, 'running' as const],
      ['gemini' as const, 'done' as const],
    ]);
    const nextSlots = studioSlotsForTasks([
      makeTask('ui', 'claude', 'running'),
      makeTask('api', 'codex', 'done'),
      makeTask('bio', 'gemini', 'done'),
    ]);
    expect(findNewlyStartedAgents(prev, nextSlots)).toEqual(['claude']);
    expect(findNewlyCompletedAgents(prev, nextSlots)).toEqual(['codex']);
  });

  it('avoids repeating the exact same dialogue line when multiple options exist', () => {
    const first = pickDialogue('claude', 'idlePoke');
    for (let i = 0; i < 6; i++) {
      expect(pickDialogue('claude', 'idlePoke', first)).not.toBe(first);
    }
  });

  it('provides cute mutter lines for all 8 built-in v0.7.0 providers across every mood', () => {
    const moods = ['workingMutter', 'quietMutter', 'idleMutter', 'doneMutter', 'errorMutter'] as const;
    for (const agent of AGENT_IDS) {
      for (const mood of moods) {
        const line = pickDialogue(agent, mood);
        expect(line.length).toBeGreaterThan(2);
        expect(pickDialogue(agent, mood, line)).not.toBe(line);
      }
    }
  });

  it('registers all 6 sprite poses for every built-in v0.7.0 provider', () => {
    const poses = ['idle', 'working', 'happy', 'thinking', 'typing1', 'typing2'] as const;
    for (const id of AGENT_IDS) {
      const profile = MASCOT_REGISTRY[id];
      expect(profile, `missing mascot profile for ${id}`).toBeDefined();
      for (const pose of poses) {
        expect(profile!.sprites[pose]).toBe(`./mascots/${id}-${pose}.png`);
      }
    }
  });
});
