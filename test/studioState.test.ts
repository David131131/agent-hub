import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_IDS, memberId, type HelpCard, type LiveTaskRecord } from '../desktop/src/shared/types.js';
import { teamDesks, type DeskContext, type DeskTarget } from '../desktop/src/components/pixel/teamDesks.js';
import type { HubConfig, WorkspaceState } from '../desktop/src/shared/types.js';
import type { WorkSession } from '../desktop/src/shared/workSessions.js';
import type { ConsultationTopic } from '../desktop/src/shared/consultations.js';
import { getMascotProfile, MASCOT_REGISTRY } from '../desktop/src/components/pixel/profiles.js';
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

describe('Project team desks', () => {
  const second = memberId('codex', '测试');
  const config: Pick<HubConfig, 'lead' | 'reviewer' | 'enabledAgents'> = {
    lead: 'claude', reviewer: 'gemini', enabledAgents: ['codex', 'claude', second, 'gemini'],
  };
  function render(snapshot: Partial<WorkspaceState>, extra: Partial<DeskContext> = {}) {
    const opened: DeskTarget[] = [];
    const workspace = {activity:'idle', liveTasks:[], messages:[], ...snapshot} as WorkspaceState;
    const desks = teamDesks(config, {workspace, onOpen: target => opened.push(target), ...extra});
    return {desks, opened};
  }

  it('shows only the configured members, lead first, and ignores old plan activity', () => {
    const {desks, opened} = render({liveTasks:[makeTask('old', 'codex', 'running')], activeAgent:'claude'});
    expect(desks.map(s => s.agent)).toEqual(['claude','codex',second,'gemini']);
    expect(desks.every(s => !s.task && s.status === 'idle' && !s.seated)).toBe(true);
    desks[2].open();
    expect(opened).toEqual([{kind:'member', agent:second}]);
  });

  it('links concurrent jobs, discussions and the lead to their exact destinations', () => {
    const sessions = [
      {id:'prior', member:{id:'codex'}, rounds:[{phase:'pending'}]},
      {id:'work', member:{id:second}, rounds:[{phase:'running'}]},
      {id:'removed', member:{id:'kimi'}, rounds:[{phase:'running'}]},
    ] as WorkSession[];
    const topics = [{id:'chat', member:{id:'gemini'}, phase:'running'}] as ConsultationTopic[];
    const {desks, opened} = render({activity:'thinking', activeAgent:'claude'}, {sessions,topics});
    expect(desks.map(d => d.label)).toEqual(['思考中','待命','执行中','回答中']);
    for (const desk of desks) desk.open();
    expect(opened).toEqual([{kind:'lead'}, {kind:'member',agent:'codex'}, {kind:'work',id:'work'}, {kind:'consult',id:'chat'}]);
  });

  it('keeps paused plan tasks, waiting workers and queued questions out of the typing count', () => {
    const paused = makeTask('paused', 'claude', 'running');
    paused.control = {phase:'paused'} as LiveTaskRecord['control'];
    const {desks, opened} = render({activity:'running', liveTasks:[paused,makeTask('go','codex','running')]}, {
      sessions: [{id:'worker',member:{id:second},rounds:[{phase:'waiting'}]}] as WorkSession[],
      topics: [{id:'topic',member:{id:'gemini'},phase:'queued'}] as ConsultationTopic[],
    });
    expect(desks.map(d => d.label)).toEqual(['已暂停','执行中','等待中','排队中']);
    expect(desks.filter(d => d.seated || d.activeCount).map(d => d.agent)).toEqual(['codex']);
    desks[0].open();
    expect(opened).toEqual([{kind:'board'}]);
  });

  it('tracks only active speakers in a meeting and the reviewing agent afterwards', () => {
    const messages = [{meetingLive:{speaking:[second,'gemini'], synthesizing:false}}] as WorkspaceState['messages'];
    expect(render({activity:'meeting',messages}).desks.filter(d=>d.activeCount).map(d=>d.agent)).toEqual([second,'gemini']);
    expect(render({activity:'reviewing',messages}).desks.filter(d=>d.activeCount).map(d=>d.agent)).toEqual(['gemini']);
  });
});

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

  it('stops only the blocked member and resumes typing when the request clears', () => {
    const tasks = [
      makeTask('read', 'kimi@阅读', 'running'),
      makeTask('plan', 'qwen@规划', 'running'),
      makeTask('review', 'kimi@复核', 'running'),
    ];
    const request: HelpCard = {
      id: 'help', created: 1000, phase: 'waiting',
      participants: [{ agent: 'kimi@阅读', title: '阅读', taskId: 'read' }],
      query: { kind: 'input', question: '需要参考哪一份资料？' },
    };
    const slots = studioSlotsForTasks(tasks, 3000, undefined, new Map([['read', request]]));
    expect(slots[0]).toMatchObject({ request, seated: false, visualState: 'thinking' });
    expect(slots.slice(1).every(slot => slot.seated && slot.visualState === 'working')).toBe(true);
    expect(studioSlotsForTasks(tasks, 4000)[0]).toMatchObject({ seated: true, visualState: 'working' });
  });

  it('provides non-repeating dialogue for providers and their named members', () => {
    const moods = [
      'working', 'done', 'idlePoke', 'workingPoke', 'donePoke', 'errorPoke', 'spam', 'handoff',
      'workingMutter', 'quietMutter', 'idleMutter', 'doneMutter', 'errorMutter',
    ] as const;
    for (const agent of AGENT_IDS) {
      const member = memberId(agent, '评审');
      for (const mood of moods) {
        const line = pickDialogue(agent, mood);
        expect(line.length).toBeGreaterThan(2);
        expect(pickDialogue(member, mood, line)).not.toBe(line);
      }
    }
  });

  it('keeps Doubao text-only, including named members', () => {
    expect(getMascotProfile('doubao')).toBeUndefined();
    expect(getMascotProfile('doubao@规划')).toBeUndefined();
    expect(MASCOT_REGISTRY).not.toHaveProperty('doubao');
  });

  it('ships six 192px RGBA sprites for each illustrated provider and reuses them for members', () => {
    const poses = ['idle', 'working', 'happy', 'thinking', 'typing1', 'typing2'] as const;
    const illustrated = AGENT_IDS.filter(id => id !== 'doubao');
    expect(Object.keys(MASCOT_REGISTRY).sort()).toEqual(illustrated.slice().sort());
    for (const id of illustrated) {
      const profile = MASCOT_REGISTRY[id];
      expect(profile.id).toBe(id);
      expect(getMascotProfile(memberId(id, '规划'))).toBe(profile);
      const images = new Set<string>();
      for (const pose of poses) {
        const src = profile.sprites[pose];
        expect(src).toBe(`./mascots/${id}-${pose}.png`);
        const png = readFileSync(new URL('../desktop/public/' + src, import.meta.url));
        expect(png.subarray(0, 8).toString('hex'), src).toBe('89504e470d0a1a0a');
        expect([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], src).toEqual([192, 192, 8, 6]);
        images.add(png.toString('base64'));
      }
      expect(images.size, id).toBe(poses.length);
    }
  });
});
