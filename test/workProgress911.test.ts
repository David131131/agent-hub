import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { noteWorkSuspension, workProgress } from '../desktop/electron/workSessions/progress.js';
import { WorkBook, type StoredWork } from '../desktop/electron/workSessions/store.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { CodexAdapter } from '../src/core/adapters/codex.js';
import { ConfigSchema } from '../src/core/config.js';
import { runCommand } from '../src/core/exec.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { runNativeTurn } from '../src/core/workSessions/native/index.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, watch: vi.fn(fs.watch) };
});

let home: string, cwd: string, key: string;
let round: WorkRound;
let controller: AbortController;
let progress: ReturnType<typeof workProgress>;
const notify = vi.fn();
beforeEach(() => {
  home = tempDir('hub-progress-');
  vi.stubEnv('AGENT_HUB_HOME', home);
  cwd = join(home, 'work');
  mkdirSync(cwd);
  key = projectKey(cwd);
  round = {
    id: '20261201-120000-aabb', taskId: 'work', started: Date.now(), phase: 'running',
    message: '准备', activity: [], files: [], checks: [], prompt: 'test',
  };
  controller = new AbortController();
  notify.mockClear();
  progress = workProgress(round, controller.signal, notify);
});
afterEach(() => {
  progress.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

it('breaks a self-test streak only on observed system sleep without losing counts or retrying work', () => {
  round.validation = { mode:'smart', scope:'standard', checks:4,
    repeat:{count:4, kind:'test', result:'passed', level:'repeat'} };
  round.tokens = 1187;
  const events = progress.observe(cwd,key,true);
  progress.stage('dispatching');
  events.onProcess('spawn');
  const event = { kind:'test', key:'e'.repeat(64), result:'passed' } as const;
  events.onOutput('command','stdout','command');
  round.validation.repeat = { count:4, kind:'test', result:'passed', level:'repeat' };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(round.started + 60 * 60 * 1000);
  expect(round.validation.sleepObserved).toBeUndefined();
  noteWorkSuspension();
  events.onNativeCheck(event);
  expect(round.validation).toEqual({ mode:'smart',scope:'standard',checks:4,sleepObserved:true });
  expect(round.phase).toBe('running');
  expect(round.tokens).toBe(1187);
  expect(controller.signal.aborted).toBe(false);
  clock.mockReturnValue(round.started + 60 * 60 * 1000 + 15000);
  events.onOutput('command','stdout','command');
  events.onNativeCheck(event);
  expect(round.validation.checks).toBe(5);
  expect(round.validation.repeat).toBeUndefined();
});

it.each(['abort','dispose','ended'])('never attributes a later sleep event to work after %s', kind => {
  round.validation = { mode:'smart', scope:'standard', checks:1 };
  if (kind === 'abort') controller.abort();
  if (kind === 'dispose') progress.dispose();
  if (kind === 'ended') round.ended=Date.now();
  noteWorkSuspension();
  expect(round.validation.sleepObserved).toBeUndefined();
});

it('accepts only real stage events and bounds output updates without inventing tool events', () => {
  const events = progress.observe(cwd, key);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000);
  events.onProcess('spawn');
  expect(round.live?.stage).toBe('preparing');
  progress.stage('queued');
  events.onProcess('spawn');
  expect(round.live?.stage).toBe('queued');
  progress.stage('dispatching');
  events.onProcess('spawn');
  expect(round.live).toEqual({ stage: 'executing', since: 100000 });
  expect(notify).toHaveBeenCalledTimes(1);
  for (let i = 1; i < 5000; i++) {
    clock.mockReturnValue(100000 + i);
    events.onProcess('output');
    events.onOutput('exec\nfile update\nprivate-path', 'stderr');
  }
  expect(notify).toHaveBeenCalledTimes(2);
  expect(round.live).toEqual({ stage: 'executing', since: 100000, lastOutputAt: 104999 });
  expect(round.lastToolAt).toBeUndefined();
  clock.mockReturnValue(105001);
  events.onProcess('output');
  expect(notify).toHaveBeenCalledTimes(3);
  events.onOutput('private-arguments', 'stdout', 'edit');
  expect(round.lastToolAt).toBe(105001);
  expect(round.message).toBe('编辑文件');
  clock.mockReturnValue(405002);
  expect(round.live?.lastOutputAt).toBe(105001);
  expect(round.lastToolAt).toBe(105001);
  expect(JSON.stringify(round)).not.toContain('private-');
  progress.stage('finishing');
  events.onOutput('late', 'stdout', 'read');
  events.onProcess('spawn');
  expect(round.live).toEqual({ stage: 'finishing', since: 405002 });
  progress.dispose();
  expect(round.live).toBeUndefined();
});

it('does not persist observations or accept them from disk, but retains reported usage', () => {
  const id = randomUUID();
  const book = new WorkBook(cwd, key);
  const row: StoredWork = {
    projectKey: key,
    session: {
      id, title: 'progress', draft: '', updated: Date.now(), rounds: [round],
      member: { id: 'gemini', label: 'test', engine: 'native', fingerprint: key, resume: 'native' },
    },
  };
  round.outputTokens = 12;
  round.cacheRead = 0;
  progress.stage('dispatching');
  progress.observe(cwd, key).onProcess('output');
  book.save(row);
  const file = join(workspacePaths(cwd).workSessions, id + '.json');
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const stored = parsed.session.rounds[0];
  expect(stored).toMatchObject({ outputTokens: 12, cacheRead: 0 });
  expect(stored).not.toHaveProperty('live');
  expect(round.live?.stage).toBe('executing');
  stored.live = round.live;
  writeFileSync(file, JSON.stringify(parsed));
  const reloaded = new WorkBook(cwd, key).entries.get(id)!.session.rounds[0];
  expect(reloaded.phase).toBe('interrupted');
  expect(reloaded.live).toBeUndefined();
});

it('records output without copying unrecognized adapter bytes, even on a non-CLI host', async () => {
  const events = progress.observe(cwd, key);
  progress.stage('dispatching');
  const adapter = new MockAdapter('gemini', (_p, opts) => {
    opts.onOutput?.('exec\nfile update\nsecret-content', 'stderr');
    expect(round.live?.stage).toBe('executing');
    expect(round.live?.lastOutputAt).toBeTypeOf('number');
    return { text: 'done', sessionId: 'private-thread' };
  });
  const result = await runNativeTurn({
    member: 'gemini', adapter, requestId: round.id, prompt: 'test',
    options: { mode: 'worker', cwd, signal: controller.signal, workerAccess: 'auto', ...events },
  });
  expect(result.ok).toBe(true);
  expect(round.lastToolAt).toBeUndefined();
  expect(JSON.stringify(round)).not.toMatch(/secret-content|private-thread/);
  const before = JSON.stringify(round);
  const late = adapter.calls[0].opts;
  late.onOutput?.('late', 'stdout', 'read');
  late.onProcess?.('output');
  expect(JSON.stringify(round)).toBe(before);
});

it('drops pending filesystem events on abort and ignores late process output', async () => {
  progress.stage('dispatching');
  const events = progress.observe(cwd, key);
  events.onProcess('spawn');
  writeFileSync(join(cwd, 'sensitive-name'), 'x');
  controller.abort();
  const before = JSON.stringify(round);
  events.onProcess('output');
  events.onOutput('other', 'stdout', 'read');
  writeFileSync(join(cwd, 'after-stop'), 'y');
  await new Promise((resolve) => setTimeout(resolve, 720));
  expect(round.live).toBeUndefined();
  expect(JSON.stringify(round)).toBe(before);
  expect(round.files).toEqual([]);
});

it('ignores events from a moved or replaced checkout', async () => {
  progress.stage('dispatching');
  progress.observe(cwd, key).onProcess('spawn');
  const old = cwd + '-old';
  renameSync(cwd, old);
  mkdirSync(cwd);
  writeFileSync(join(old, 'old-name'), 'first');
  writeFileSync(join(cwd, 'replacement'), 'second');
  await new Promise((resolve) => setTimeout(resolve, 850));
  expect(round.live?.lastFileAt).toBeUndefined();
  expect(round.files).toEqual([]);
});

it('does not report spawn failures as execution or expose process bytes to an observer', async () => {
  const events = vi.fn(() => { throw Error('observer'); });
  const failure = await runCommand(join(home, 'missing'), [], { cwd, onProcess: events });
  expect(failure.spawnError).toBeTruthy();
  expect(events).not.toHaveBeenCalled();
  const bin = fakeBin(home, 'private-exec', "console.error('trace'); console.log('payload')");
  const result = await runCommand(bin, [], { cwd, onProcess: events });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim()).toBe('payload');
  expect(result.stderr.trim()).toBe('trace');
  expect(events.mock.calls).toEqual([['spawn'], ['output'], ['output']]);
});

it('coalesces alternating tool events and cancels delayed notifications when checking starts', () => {
  vi.useFakeTimers();
  const events = progress.observe(cwd, key);
  progress.stage('dispatching');
  events.onProcess('spawn');
  notify.mockClear();
  for (let i = 0; i < 4000; i++) events.onOutput('', 'stdout', i % 2 ? 'read' : 'search');
  expect(round.activity).toHaveLength(24);
  expect(round.message).toBe('读取文件');
  expect(notify).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1000);
  expect(notify).toHaveBeenCalledTimes(2);
  events.onOutput('', 'stdout', 'edit');
  progress.clear();
  vi.advanceTimersByTime(4000);
  expect(notify).toHaveBeenCalledTimes(2);
});

it('checks only the bound root when the watcher fails and stops on replacement or cancellation', () => {
  vi.useFakeTimers();
  vi.mocked(watch).mockImplementationOnce(() => { throw Error('EMFILE'); });
  progress.stage('dispatching');
  progress.observe(cwd, key).onProcess('spawn');
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(5000);
  expect(round.live?.lastFileAt).toBeUndefined();
  writeFileSync(join(cwd, 'transient-name'), 'data');
  // Choose a later time: backdating mtime can change birthtime on APFS.
  utimesSync(cwd, new Date(), new Date(Date.now() + 60_000));
  vi.advanceTimersByTime(2500);
  const last = round.live?.lastFileAt;
  expect(last).toBeTypeOf('number');
  expect(JSON.stringify(round)).not.toContain('transient-name');
  vi.advanceTimersByTime(5000);
  expect(round.live?.lastFileAt).toBe(last);
  renameSync(cwd, cwd + '-old');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'unrelated'), 'data');
  vi.advanceTimersByTime(2500);
  expect(round.live?.lastFileAt).toBe(last);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps simultaneous checkouts distinct and never opens the directory before dispatch', () => {
  vi.useFakeTimers();
  vi.mocked(watch).mockClear();
  vi.mocked(watch).mockImplementationOnce(() => { throw Error('EMFILE'); })
    .mockImplementationOnce(() => { throw Error('EMFILE'); });
  const second = join(home, 'peer');
  mkdirSync(second);
  const peer: WorkRound = { ...round, id: '20261201-120000-aabc', activity: [] };
  const peerProgress = workProgress(peer, controller.signal, notify);
  try {
    const one = progress.observe(cwd, key);
    const two = peerProgress.observe(second, projectKey(second));
    progress.stage('dispatching');
    peerProgress.stage('queued');
    expect(watch).not.toHaveBeenCalled();
    one.onProcess('spawn');
    expect(watch).toHaveBeenCalledTimes(1);
    peerProgress.stage('dispatching');
    two.onProcess('spawn');
    expect(watch).toHaveBeenCalledTimes(2);
    writeFileSync(join(second, 'second-only'), 'x');
    utimesSync(second, new Date(), new Date(Date.now() + 60_000));
    vi.advanceTimersByTime(2500);
    expect(peer.live?.lastFileAt).toBeTypeOf('number');
    expect(round.live?.lastFileAt).toBeUndefined();
    expect(vi.getTimerCount()).toBe(2);
    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    peerProgress.dispose();
  }
});

it.skipIf(process.platform !== 'darwin')('observes Codex live input without copying private protocol events or creating tool activity', async () => {
  const bin = fakeBin(home, 'codex', String.raw`
    if (process.argv[2] !== 'app-server') process.exit(2);
    const {randomUUID} = require('node:crypto');
    const threadId = randomUUID(), turnId = randomUUID(), cwd = process.cwd();
    const send = packet => console.log(JSON.stringify(packet));
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      const ok = result => send({ id, result });
      if (method === 'initialize') return ok({ userAgent: 'agent_hub/0.179.0 (fixture)' });
      if (method === 'thread/start') return ok({
        thread: { id:threadId, cwd, status:{ type:'idle' } }, cwd, model:params.model,
        approvalPolicy: 'never', sandbox: { type:'workspaceWrite', networkAccess:false, writableRoots:[] }
      });
      if (method !== 'turn/start') return;
      const turn = { id:turnId, status:'inProgress' };
      ok({turn});
      const event = (method, data) => send({ method, params:{ threadId, turnId, ...data } });
      event('turn/started', {turn});
      event('item/started', {item:{type:'unknownPrivateType', text:'private-reasoning'}});
      event('item/completed', {item:{type:'agentMessage', phase:'final_answer', text:'done'}});
      event('turn/completed', {turn:{id:turnId, status:'completed'}});
    });
  `);
  const adapter = new CodexAdapter({ ...ConfigSchema.parse({}).agents.codex, bin, workerSandbox: 'workspace-write' });
  const onSteer = vi.fn();
  progress.stage('dispatching');
  const result = await runNativeTurn({
    member: 'codex', adapter, requestId: round.id, prompt: 'fixture', cliVersion: 'codex-cli 0.179.0', onSteer,
    options: {
      mode: 'worker', workerAccess: 'auto', cwd, signal: controller.signal,
      timeoutMs: 15000, ...progress.observe(cwd, key),
    },
  });
  expect(result, result.error).toMatchObject({ ok:true, text:'done', continuity:'new' });
  expect(onSteer.mock.calls[0][0]).toBeTypeOf('function');
  expect(onSteer).toHaveBeenLastCalledWith(undefined);
  expect(round.live).toMatchObject({ stage:'executing', lastOutputAt:expect.any(Number) });
  expect(round.lastToolAt).toBeUndefined();
  expect(round.activity).toEqual(['原生成员进程已启动', '已收到成员输出']);
  expect(JSON.stringify(round)).not.toMatch(/unknownPrivateType|private-reasoning/);
  expect(JSON.stringify(round)).not.toContain(result.sessionId!);
});
