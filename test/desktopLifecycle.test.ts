import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { DesktopStore, visibleBounds } from '../desktop/electron/desktopStore.js';
import { SilenceTracker, destination, menuProjects, quietAfter } from '../desktop/electron/background.js';
import { getHistoricalRunDetail, readRunLog } from '../desktop/electron/runs.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { applyProgress, transcriptPage } from '../desktop/src/shared/desktop.js';
import { leadLinkCurrent, resultLinkCurrent, taskNotice } from '../desktop/src/shared/notifications.js';
import { byTask } from '../desktop/src/components/assistance/displayState.js';
import type { WorkState } from '../desktop/src/shared/workSessions.js';
import type { ConsultationState } from '../desktop/src/shared/consultations.js';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import type { LiveTaskRecord, WorkspaceState, HelpCard } from '../desktop/src/shared/types.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const primary = { x: 0, y: 25, width: 1440, height: 875 };
const left = { x: -1920, y: 0, width: 1920, height: 1080 };
const normal = { x: -1820, y: 10, width: 1200, height: 720 };
describe('desktop lifecycle', () => {
  it('restores negative coordinates and clamps an unplugged, invalid or too-large placement', () => {
    expect(visibleBounds(normal, [primary, left], primary)).toEqual(normal);
    expect(visibleBounds(normal, [primary], primary)).toEqual({ x: 120, y: 102, width: 1200, height: 720 });
    expect(visibleBounds({ ...normal, y: NaN }, [primary], primary).width).toBe(1360);
    const small = { x: 0, y: 0, width: 800, height: 600 };
    expect(visibleBounds(normal, [small], small)).toEqual(small);
    expect(visibleBounds({ ...normal, x: 900, y: 650 }, [primary], primary)).toEqual({
      x: 240,
      y: 180,
      width: 1200,
      height: 720,
    });
  });
  it('remembers fullscreen without saving transient screen dimensions or enabling quota by default', () => {
    const dir = tempDir();
    const first = new DesktopStore(dir);
    expect(first.claude).toBe(false);
    first.remember({ bounds: normal, fullscreen: true, maximized: false });
    expect(first.channel).toBe('stable');
    first.setChannel('beta');
    first.close();
    const next = new DesktopStore(dir);
    expect(next.placement?.bounds).toEqual(normal);
    expect(next.placement?.fullscreen).toBe(true);
    expect(next.claude).toBe(false);
    expect(next.channel).toBe('beta');
    expect(next.problem).toBeUndefined();
    next.setChannel('stable');
    next.close();
    expect(new DesktopStore(dir).claude).toBe(false);
  });
  it('detects an unclean shutdown with active jobs and caps diagnostics without storing arbitrary text', () => {
    const dir = tempDir();
    const file = join(dir, 'desktop-health.json');
    writeFileSync(
      file,
      JSON.stringify({
        open: true,
        active: 3,
        events: [
          { issue: 'renderer', at: 12, code: 'secret', path: '/secret', stack: 'secret', active: 1 },
          { issue: 'secret', at: 4 },
        ],
      }),
    );
    const next = new DesktopStore(dir);
    expect(next.problem).toMatchObject({ issue: 'unexpected', active: 3 });
    expect(readFileSync(file, 'utf8')).not.toContain('secret');
    for (let i = 0; i < 20; i++) next.record('utility', 1, i);
    expect(next.diagnostics).toHaveLength(12);
    next.running(2);
    const restarted = new DesktopStore(dir);
    expect(restarted.problem).toMatchObject({ issue: 'unexpected', active: 2 });
    restarted.close();
    expect(new DesktopStore(dir).problem).toBeUndefined();
  });
  it('ignores malformed preferences and strictly validates desktop commands', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'desktop-settings.json'), '{"claudeQuotaConsent":"true","bounds":{}}');
    const store = new DesktopStore(dir);
    expect(store.claude).toBe(false);
    expect(store.placement).toBeUndefined();
    expect(() => validateIpc('hub:desktop', ['disableClaude'])).toThrow();
    expect(() => validateIpc('hub:desktop', ['enableClaude'])).toThrow();
    expect(() => validateIpc('hub:desktop', ['enableClaude', true])).toThrow();
    expect(() => validateIpc('hub:desktop', ['push'])).toThrow();
    expect(() => validateIpc('hub:readRunLog', ['20261220-013253-abcd', '../test.log'])).toThrow();
  });
});
const task = (id: string, status: LiveTaskRecord['status'] = 'running') =>
  ({
    task: { id, title: id, dependsOn: [] },
    agent: 'codex',
    status,
    startedAt: 10,
    output: '',
    filesChanged: [],
  }) as unknown as LiveTaskRecord;
const card: HelpCard = {
  id: 'ask',
  phase: 'waiting',
  created: 0,
  runId: 'run',
  query: { kind: 'input', question: '补充资料' },
  participants: [{ agent: 'codex', title: '补充图文', taskId: 'copy' }],
};
function project(): WorkspaceState {
  return {
    ...emptyWorkspace('/home/demo'),
    activity: 'running',
    jobId: 'job',
    runId: 'run',
    requests: [card],
    liveTasks: [task('copy'), task('api'), task('test', 'queued'), task('setup', 'done')],
  };
}
describe('background work', () => {
  it('only links an active request to its actual run, member and task', () => {
    const ws = project();
    const link = destination(ws, 'copy');
    expect(leadLinkCurrent(link,ws)).toBe(true);
    expect(byTask(ws.requests,ws.runId,ws.liveTasks).get('copy')?.id).toBe('ask');
    for (const mismatch of [
      { runId: 'other' }, { repairId: 'different' },
      { participants: [{ ...card.participants[0], agent:'gemini' as const }] },
    ]) {
      const stale = { ...ws, requests: [{ ...card, ...mismatch }] };
      expect(leadLinkCurrent(link,stale)).toBe(false);
      expect(byTask(stale.requests,stale.runId,stale.liveTasks).has('copy')).toBe(false);
      expect(destination(stale, 'copy').requestId).toBeUndefined();
    }
    expect(leadLinkCurrent(link, { ...ws, conversationId: 'different' })).toBe(false);
    expect(leadLinkCurrent({ ...link, requestId:'missing' }, ws)).toBe(false);
  });
  it('pins the same assistance request across project, task, menu and notification entry points', () => {
    const state = project();
    const actual = destination(state, 'copy');
    const menu = menuProjects([state], [], new Set())[0];
    const target = taskNotice({ state, reason: 'assistance' })!.target;
    expect(menu.items[0].target).toEqual(actual);
    expect(menu.target).toEqual(actual);
    expect(target).toEqual(actual);
    expect(leadLinkCurrent(target, { ...state, runId: 'newer' })).toBe(false);
    expect(leadLinkCurrent(target, { ...state, requests: [] })).toBe(false);
    const shared = { ...state, requests: [{ ...card, participants: [
      ...card.participants, { ...card.participants[0], taskId: 'api' },
    ] }] };
    expect(destination(shared).taskId).toBeUndefined();
    expect(destination(shared).requestId).toBe('ask');
    const repair = { ...state, requests: [{ ...card, repairId:'different' }] };
    expect(destination(repair).runId).toBeUndefined();
    expect(destination(repair).taskId).toBeUndefined();
    state.requests = [{ ...card, phase: 'resuming' }];
    expect(taskNotice({ state, reason: 'assistance' })).toBeUndefined();
    expect(leadLinkCurrent(target, state)).toBe(false);
  });
  it('rejects a late result link for the same project path and previous round', () => {
    const link = { ...destination(project()), projectKey:'p', resultId:'r', workSessionId:'s',
      head:'h', resultPhase:'pending' };
    const current = {projectKey:'p', sessions:[{id:'s', rounds:[{id:'r',head:'h',phase:'pending'}]}]} as WorkState;
    expect(resultLinkCurrent(link,current)).toBe(true);
    for (const mismatch of [{projectKey:'other'},{resultId:'next'},{head:'old'},{resultPhase:'published'},{workSessionId:'other'}]) {
      expect(resultLinkCurrent({...link,...mismatch}, current)).toBe(false);
    }
    const topic = { ...link, workSessionId:undefined, consultationId:'s', resultPhase:'idle' };
    const history = {projectKey:'p',topics:[{id:'s',messages:[{id:'r'}],phase:'idle'}]} as ConsultationState;
    expect(resultLinkCurrent(topic,history)).toBe(true);
    expect(resultLinkCurrent({...topic, resultId:'old'}, history)).toBe(false);
  });
  it('keeps project, conversation, request and task identities separate and displays progress', () => {
    const ws = project();
    const [row] = menuProjects([emptyWorkspace('unused'), ws], [], new Set());
    expect(row.label).toContain('1/4');
    expect(row.label).toContain('1 项工作中');
    expect(row.waiting).toBe(1);
    expect(row.items).toHaveLength(3);
    expect(destination(ws, 'copy')).toEqual({
      path: ws.path,
      conversationId: ws.conversationId,
      requestId: 'ask',
      taskId: 'copy',
      runId: 'run',
      tab: 'chat',
    });
    expect(destination(ws, 'api')).toMatchObject({ taskId: 'api', runId: 'run', tab: 'board' });
    ws.requests = [{ ...card, phase: 'checking' }];
    expect(menuProjects([ws], [], new Set())[0].waiting).toBe(0);
    ws.activity = 'idle';
    ws.requests = [{ ...card, phase: 'interrupted' }];
    expect(menuProjects([ws], [], new Set())[0].label).toContain('待恢复');
  });
  it('notifies once per quiet spell, excluding blocked workers, dependencies and delayed retries', () => {
    const tracker = new SilenceTracker();
    const ws = project(),
      clear = new Set<string>();
    const retry = task('retry');
    retry.retries = [{ started: false } as NonNullable<LiveTaskRecord['retries']>[number]];
    ws.liveTasks.push(retry);
    const tick = (t: number) => tracker.sample([ws], clear, t);
    for (let t = 10; t < quietAfter; t += 60_000) expect(tick(t).fresh).toEqual([]);
    expect(tick(quietAfter + 10).fresh.map((q) => q.taskId)).toEqual(['api']);
    expect(tick(quietAfter + 20).fresh).toEqual([]);
    ws.liveTasks[1].lastOutputAt = quietAfter + 30;
    expect(tick(quietAfter + 30).quiet).toEqual([]);
    for (let t = 60_000; t <= quietAfter; t += 60_000) tick(quietAfter + 30 + t);
    expect(tick(quietAfter * 2 + 31).quiet).toHaveLength(1);
    ws.activity = 'idle';
    expect(tick(quietAfter * 2 + 32).quiet).toEqual([]);
  });
  it('restarts the quiet timer on direct tool activity and ignores inactive tasks in a restored project', () => {
    const tracker = new SilenceTracker(),
      ws = project();
    ws.activity = 'thinking';
    ws.jobStartedAt = 1;
    ws.requests = [];
    const tick = (t: number) => tracker.sample([ws], new Set(), t);
    for (let t = 1; t < quietAfter; t += 50_000) tick(t);
    ws.phase = '直接执行 · 正在读文件';
    expect(tick(quietAfter + 1).fresh).toEqual([]);
    ws.activity = 'idle';
    ws.requests = [{ ...card, phase: 'interrupted' }];
    expect(menuProjects([ws], [], new Set())[0].items).toHaveLength(1);
  });
  it('restarts timing on speaker updates and does not include the meeting time in the report', () => {
    const tracker = new SilenceTracker(),
      ws = project();
    ws.activity = 'meeting';
    ws.requests = [];
    ws.jobStartedAt = 1;
    const tick = (time: number) => tracker.sample([ws], new Set(), time);
    for (let time = 1; time < quietAfter; time += 60_000) tick(time);
    ws.revision++;
    expect(tick(quietAfter + 1).quiet).toHaveLength(0);
    for (let time = quietAfter + 1; time < 2 * quietAfter; time += 60_000) tick(time);
    expect(tick(2 * quietAfter + 1).fresh).toHaveLength(1);
    ws.activity = 'reviewing';
    expect(tick(2 * quietAfter + 2).quiet).toHaveLength(0);
    ws.activity = 'idle';
    ws.notice = '待确认';
    expect(destination(ws).tab).toBe('chat');
  });
  it('resets after sleep, permission sheets, waiting or switching jobs without dispatching anything', () => {
    const tracker = new SilenceTracker(),
      ws = project();
    ws.activity = 'thinking';
    ws.jobStartedAt = 1;
    const clear = new Set<string>();
    for (let t = 1; t < 500_000; t += 50_000) expect(tracker.sample([ws], clear, t).quiet).toEqual([]);
    ws.requests = [];
    tracker.sample([ws], clear, 500_000);
    expect(tracker.sample([ws], clear, 1_000_000).quiet).toEqual([]);
    for (let t = 1_050_000; t < 1_300_000; t += 50_000) tracker.sample([ws], clear, t);
    expect(tracker.sample([ws], new Set([ws.path]), 1_300_000).quiet).toEqual([]);
    expect(tracker.sample([ws], clear, 1_310_000).quiet).toEqual([]);
    expect(ws.activity).toBe('thinking');
  });
});
describe('bounded history', () => {
  it('uses a bounded page even for very old search hits and returns to the latest reply', () => {
    expect(transcriptPage(100_000, undefined, 1)).toEqual({ start: 0, end: 120, remaining: 99880 });
    expect(transcriptPage(100_000, undefined, 50000)).toEqual({ start: 49940, end: 50060, remaining: 49940 });
    expect(transcriptPage(100_000)).toEqual({ start: 99880, end: 100000, remaining: 0 });
  });
  it('reuses the transcript on progress and discards stale, uninitialized or foreign conversation updates', () => {
    const ws = project();
    const { messages, ...progress } = ws;
    const prev = { [ws.path]: ws };
    const next = applyProgress(prev, { ...progress, revision: 3, phase: 'progress' });
    expect(next[ws.path].messages).toBe(messages);
    expect(next[ws.path].phase).toBe('progress');
    expect(applyProgress(next, progress)).toBe(next);
    expect(applyProgress(next, { ...progress, revision: 9, conversationId: 'old' })).toBe(next);
    expect(applyProgress({}, progress)).toEqual({});
  });
  it('lists logs lazily, reads a UTF-8 tail and rejects invalid file names', () => {
    const home = tempDir(),
      runId = '20261220-014100-abcd',
      folder = join(home, 'runs', runId);
    vi.stubEnv('AGENT_HUB_HOME', home);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.json'), JSON.stringify({ cwd: home, plan: { tasks: [] } }));
    const expected = '工作'.repeat(50_000);
    writeFileSync(join(folder, 'task.log'), 'x'.repeat(700_000) + expected);
    expect(getHistoricalRunDetail(runId, true)?.logs).toEqual({ 'task.log': '' });
    expect(readRunLog(runId, 'task.log')).toBe(expected);
    expect(() => readRunLog(runId, '../task.log')).toThrow();
    expect(() => readRunLog('..', 'task.log')).toThrow();
    expect(() => readRunLog(runId, 'plan.json')).toThrow();
  });
});
