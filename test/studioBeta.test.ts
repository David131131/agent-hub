import { describe, expect, it, vi } from 'vitest';
import type { AgentId, HelpCard, LiveTaskRecord, WorkspaceState } from '../desktop/src/shared/types.js';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';
import { workIdentity } from '../desktop/src/components/workbench/identity.js';
import { teamDesks } from '../desktop/src/components/pixel/teamDesks.js';

const lead = 'claude@园丁', worker = 'codex@园丁';
const config = { enabledAgents: [lead, worker] as [AgentId,AgentId], lead, reviewer: worker } as const;
function round(id: string, extra: Partial<WorkRound> = {}): WorkRound {
  return { id, prompt: 'timer', taskId: 'work', phase: 'running', message: '', started: 1000,
    files: [], checks: [], activity: [], live: { stage: 'executing', since: 1001 }, ...extra };
}
function work(id: string, last: WorkRound, agent: AgentId = worker): WorkSession {
  return { id, rounds: [last], title: '计时器', draft: '', updated: last.ended ?? last.started,
    member: { id: agent, label: '园丁', engine: 'native', resume: 'native', fingerprint: agent } };
}
const job: LiveTaskRecord = { task: { id: 'theme', title: '主题', type:'general', instructions:'edit', dependsOn:[] },
  waveIndex:0, reason:'test', output:'', filesChanged:[], status: 'running', agent: worker };
function request(id: string, agent: AgentId, extra: Partial<HelpCard> = {}, taskId?: string): HelpCard {
  return { id, created: 1, phase: 'waiting', query: { kind: 'permission', question: 'Open settings?' },
    participants: [{ agent, taskId, title: '计时器' }], ...extra };
}
function desks(extra: Partial<WorkspaceState>, sessions: WorkSession[] = [], progress?: Parameters<typeof teamDesks>[1]['progress']) {
  const workspace = { path: 'project', activity: 'idle', conversationId: 'chat', messages: [], liveTasks: [], ...extra } as WorkspaceState;
  const onOpen = vi.fn(), locate = vi.fn();
  const team = teamDesks(config, { workspace, sessions, onOpen, locate, progress });
  return { first: team[0], second: team[1], onOpen, locate };
}

describe('studio destinations use the identities in the current workspace', () => {
  it('keeps a simultaneous native request out of the Lead desk and routes both cards exactly', () => {
    const native = request('native', worker, { repairId: 'r2' });
    const main = request('main', lead, { planning: true });
    const { first, second, locate } = desks({ activity: 'thinking', activeAgent: lead, requests: [native, main] },
      [work('s1', round('r1')), work('s2', round('r2', { phase: 'waiting' }))]);
    expect(first.request?.id).toBe('main');
    expect(second.request?.id).toBe('native');
    expect(second.activeCount).toBe(1);
    first.open(); second.open(); second.activities?.at(-1)?.open();
    expect(locate.mock.calls.map(([arg]) => arg)).toMatchObject([
      { kind: 'lead', sessionId: 'chat', requestId: 'main' },
      { kind: 'work', sessionId: 's2', runId: 'r2', requestId: 'native' },
      { kind: 'work', sessionId: 's2', runId: 'r2', requestId: 'native' },
    ]);
  });
  it('rejects unrelated work and plan requests after a reassignment, even for identical aliases', () => {
    const { second, locate, onOpen } = desks({ activity: 'running', liveTasks: [job], runId: 'plan', requests: [
      request('wrong-member', lead, { runId: 'plan' }, 'theme'),
      request('old', worker, { runId: 'old' }, 'theme'),
      request('not-for-work', worker, { runId: 'r2' }, 'theme'),
      request('other-work', lead, { repairId: 'r2' }),
    ] }, [work('s2', round('r2'))]);
    expect(second.activities?.every(row => !row.waiting)).toBe(true);
    second.open();
    expect(onOpen).toHaveBeenCalledWith({ kind: 'work', id: 's2' });
    expect(locate).not.toHaveBeenCalled();
  });
  it('does not mask a native approval behind a different running session', () => {
    const { second, onOpen } = desks({}, [work('active', round('a')), work('approval', round('b', { awaitingApproval: true }))]);
    expect(second).toMatchObject({ label: '等待确认', seated: false, activeCount: 1 });
    second.open();
    expect(onOpen).toHaveBeenCalledWith({ kind: 'work', id: 'approval' });
  });
  it('restores an interrupted request even when no Lead process is running and retires it after resolution', () => {
    const card = request('idle-help', worker, { runId: 'plan', phase: 'interrupted' }, 'theme');
    const base = { liveTasks: [job], runId: 'plan' };
    const { second, locate } = desks({ ...base, requests: [card] });
    expect(second).toMatchObject({ label: '已中断', activeCount: 0, seated: false });
    second.open();
    expect(locate).toHaveBeenCalledWith({ runId: 'plan', taskId: 'theme', requestId: 'idle-help' });
    expect(desks(base).second.status).toBe('idle');
  });
  it('links an interrupted final round without starting animation or accepting stale progress', () => {
    const old = work('old', round('r2', { ended: 2000, phase: 'interrupted', live: undefined }));
    const { second, onOpen } = desks({}, [old], { id: 'old', member: worker, requestId: 'r1', message: 'typing', title: 'Old' });
    expect(second).toMatchObject({ label: '已中断', activeCount: 0, seated: false });
    expect(second.activities?.[0]?.round).toBeUndefined();
    second.open();
    expect(onOpen).toHaveBeenCalledWith({ kind: 'work', id: 'old' });
    const newer = work('new', round('r3', { ended: 3000, phase: 'published' }));
    expect(desks({}, [newer, old]).second.status).toBe('idle');
  });
});

describe('live studio labels follow reported state', () => {
  it.each([
    [{ phase: 'waiting', live: { stage: 'queued', since: 1000 } }, '排队中', false],
    [{ phase: 'running' }, '执行中', true],
    [{ phase: 'checking', checkProgress: { name: 'test', index: 1, total: 1 } }, '检查待确认', false],
    [{ phase: 'checking', checkProgress: { name: 'test', index: 1, total: 1, started: 1001 } }, '检查中', false],
    [{ phase: 'stopping' }, '正在停止', false],
  ] as const)('labels %o without guessing the cause from log text', (fields, label, seated) => {
    const { second } = desks({}, [work('a',round('r',fields))]);
    expect(second).toMatchObject({ label, seated });
  });
  it('switches from an authorization to its native worker when the request goes away', () => {
    const requestCard=request('auth',worker,{repairId:'r1'});
    const sessions=[work('s1',round('r1'))];
    const pending=desks({requests:[requestCard]},sessions).second;
    expect(pending).toMatchObject({label:'待授权',seated:false});
    const {second,onOpen}=desks({},sessions);
    expect(second.destination).not.toBe(pending.destination);
    second.open();
    expect(onOpen).toHaveBeenCalledWith({kind:'work',id:'s1'});
  });
  it('shows a read-only interrupted record even when it is not resumable', () => {
    const interrupted = request('interrupted',lead,{planning:true,phase:'interrupted',
      recovery:{canResume:false,scope:'request',taskIds:[],requestIds:['interrupted']}});
    const {first,locate}=desks({requests:[interrupted]});
    expect(first).toMatchObject({label:'已中断',activeCount:0,seated:false});
    first.open();
    expect(locate).toHaveBeenCalledWith(expect.objectContaining({kind:'lead',sessionId:'chat',requestId:'interrupted'}));
  });
});

describe('working version and active recipient', () => {
  const head = 'ab867941'.repeat(5);
  const result = round('r2',{phase:'pending',live:undefined,ended:3000,head,canReview:true});
  const session = {...work('s',result), candidateId:'r2'};
  it('describes the actual candidate even on an uncleared failed check', () => {
    expect(workIdentity(session,true)).toMatchObject({state:'待审阅',source:'ab867941',version:head});
    expect(workIdentity({...session,rounds:[{...result,checks:[{name:'test',state:'failed'}],verification:'passed'}]},true))
      .toMatchObject({state:'检查失败',source:'待审阅 ab867941'});
    expect(workIdentity(session,false).state).toBe('旧配置');
  });
  it('does not claim that a previous candidate is a new result or a new starting point', () => {
    const failed={...session,rounds:[result,round('r3',{phase:'failed',ended:4000})]};
    expect(workIdentity(failed,true)).toMatchObject({state:'执行失败',source:'上版 ab867941'});
    expect(workIdentity({...session,rounds:[result,round('r3')]},true))
      .toMatchObject({state:'执行中',version:undefined});
    expect(workIdentity({...session,rounds:[result,round('r3',{from:head})]},true))
      .toMatchObject({state:'执行中',source:'起点 ab867941'});
  });
  it('never promotes an unverified, missing, discarded, or reverted version', () => {
    for (const patch of [{head:undefined},{canReview:false},{id:'elsewhere'}])
      expect(workIdentity({...session,rounds:[{...result,...patch}]},true)).toMatchObject({state:'版本待核对',version:undefined});
    for(const phase of ['discarded','reverted'] as const)
      expect(workIdentity({...session,rounds:[{...result,phase}]},true).version).toBeUndefined();
    expect(workIdentity({...session,rounds:[{...result,phase:'published'}]},true)).toMatchObject({state:'已采纳',version:head});
  });
  it('keeps uncertain delivery visible when an earlier supplement was rejected', () => {
    const guidance=['rejected','unknown'].map((status,i)=>({status,id:'g'+i,at:1000,text:'test'})) as WorkRound['guidance'];
    expect(workIdentity({...session,rounds:[{...result,guidance}]},true).state).toBe('送达状态未知');
  });
});
