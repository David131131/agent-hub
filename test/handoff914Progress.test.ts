import { describe, expect, it } from 'vitest';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';
import type { AgentId, WorkspaceState } from '../desktop/src/shared/types.js';
import { activitySince } from '../desktop/src/components/workSessions/progress.js';
import { teamDesks } from '../desktop/src/components/pixel/teamDesks.js';

const round = (extra: Partial<WorkRound> = {}): WorkRound => ({
  phase: 'running', started: 10_000, id: 'turn', taskId: 'work', prompt: 'Example',
  live: { stage: 'executing', since: 15_000 }, message: '等待成员执行',
  activity: ['等待成员执行'], checks: [], files: [], ...extra,
});
function desk(r: WorkRound, agent: AgentId = 'claude') {
  const session = { id: 'one', member: { id: agent }, title: 'Draft', rounds: [r] } as WorkSession;
  return teamDesks({enabledAgents:[agent], lead:agent, reviewer:agent}, {
    workspace: { activity:'idle' } as WorkspaceState, sessions: [session], onOpen() {},
  })[0];
}

describe('Local activity clock and pixel desk', () => {
  it.each(['tool', 'file', 'output'])('avoids a false quiet warning when %s arrives after the last local tick', kind => {
    const r = round();
    const arrived = 321_001;
    if (kind === 'tool') r.lastToolAt = arrived;
    if (kind === 'file') r.live!.lastFileAt = arrived;
    if (kind === 'output') r.live!.lastOutputAt = arrived;
    expect(activitySince(r, 321_000)).toEqual({ quiet:false, latest:undefined });
    expect(activitySince(r, arrived)).toEqual({ quiet:false, latest:{kind, at:arrived} });
    expect(activitySince(r, arrived + 300_000)?.quiet).toBe(true);
  });
  it.each(['codex','claude','gemini','kimi','dsh'] as const)('uses the reported stage for %s', member => {
    expect(desk(round({awaitingApproval:true}),member)).toMatchObject({
      status:'queued', seated:false, activeCount:0, label:'等待确认',
    });
    expect(desk(round({live:{stage:'queued',since:15_000}}),member)).toMatchObject({
      status:'queued', seated:false, label:'排队中',
    });
    expect(desk(round({phase:'waiting', live:undefined, message:'登录确认'}),member)).toMatchObject({
      status:'queued', seated:false, label:'待协助',
    });
    expect(desk(round({live:{stage:'preparing',since:15_000}}),member)).toMatchObject({
      status:'running', seated:false, label:'正在准备',
    });
    expect(desk(round({live:{stage:'finishing',since:15_000}}),member)).toMatchObject({
      status:'running', seated:false, label:'正在整理改动',
    });
    expect(desk(round(),member)).toMatchObject({status:'running',seated:true,activeCount:1,label:'执行中'});
  });
  it('does not show the old queue message after dispatch or a counter on completed work', () => {
    expect(desk(round()).activities?.[0].detail).toBeFalsy();
    expect(desk(round({phase:'pending', ended:30_000})).activities).toEqual([]);
    expect(desk(round({ended:30_000})).activities).toEqual([]);
  });
  it('keeps legacy phase-only desks readable without inventing elapsed time or a reason', () => {
    const waiting=desk({phase:'waiting'} as WorkRound);
    expect(waiting.label).toBe('等待中');
    expect(waiting.activities?.[0]?.round).toBeUndefined();
    const minimal=desk(round({activity:undefined,message:'已收到成员输出'}));
    expect(minimal.activities?.[0]?.detail).toBe('已收到成员输出');
  });
});
