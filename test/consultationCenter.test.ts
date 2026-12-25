import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync, renameSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ConsultationCenter } from '../desktop/electron/consultations.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { ConfigSchema, type AgentId, type AgentRunResult } from '../src/core/index.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { meterTurn, saveUsageSettings, usageReport, usageFolder } from '../src/core/usageStore.js';
import { MockAdapter, tempDir } from './helpers.js';
import type { ConsultationTopic } from '../desktop/src/shared/consultations.js';

let home: string, dir: string, other: string;
const result = { ok: true, text: 'answer', tokens: 21, exitCode: 0, durationMs: 2, stdout: '', stderr: '' };
beforeEach(() => {
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  dir = join(home, 'alpha');
  other = join(home, 'beta');
  for (const path of [dir, other]) mkdirSync(path);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function setup(handler: ConstructorParameters<typeof MockAdapter>[1] = () => result) {
  const ids: AgentId[] = ['codex', 'gemini', 'gemini@review', 'claude'];
  const config = ConfigSchema.parse({ enabledAgents: ids });
  const adapters = Object.fromEntries(ids.map((id) => [id, new MockAdapter(id, handler)]));
  const opened = (path: string) => ({
    key: projectKey(path),
    statuses: ids.map((id) => ({ id, installed: true, auth: 'ok' as const, name: id })),
  });
  const fresh = () =>
    new ConsultationCenter(
      opened,
      () => adapters,
      () => config,
    );
  const center = fresh();
  const list = (path = dir) => center.command(path, { type: 'list' });
  function create(member: AgentId = 'codex', path = dir) {
    const { projectKey, members } = list(path);
    return center.command(path, {
      type: 'create',
      projectKey,
      member,
      fingerprint: members.find((m) => m.id === member)!.fingerprint,
    }).topics[0];
  }
  function send(topic: ConsultationTopic, text = 'question', path = dir) {
    return center
      .command(path, {
        type: 'send',
        id: topic.id,
        projectKey: projectKey(path),
        fingerprint: topic.member.fingerprint,
        text,
      })
      .topics.find((t) => t.id === topic.id)!;
  }
  function stop(topic: ConsultationTopic, path = dir) {
    center.command(path, { type: 'stop', id: topic.id, projectKey: projectKey(path), requestId: topic.requestId! });
  }
  const done = async () => {
    await vi.waitFor(() => expect(center.busy).toBe(false), { interval: 5 });
  };
  return { list, create, send, stop, done, adapters, center, config, fresh };
}

it('keeps local draft, rename and delete functional when unreadable budgets prevent dispatch', () => {
  const { create, center, send, fresh } = setup();
  const { id } = create();
  const key = projectKey(dir);
  const edit = { id, projectKey: key };
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'balanced' });
  writeFileSync(join(usageFolder(dir), 'settings.json'), '{');
  const state = center.command(dir, { ...edit, type: 'draft', text: 'only local' });
  expect(state.warning).toContain('预算');
  center.command(dir, { ...edit, type: 'rename', title: 'new title' });
  expect(fresh().command(dir, { type: 'list' }).topics[0]).toMatchObject({ title: 'new title', draft: 'only local' });
  expect(() => send(state.topics[0])).toThrow(/预算/);
  center.command(dir, { ...edit, type: 'delete' });
  expect(fresh().command(dir, { type: 'list' }).topics).toHaveLength(0);
});

it('does not lose a real answer if the subscribed window is no longer available', async () => {
  const { center, create, send, done, list } = setup();
  center.onChange = () => {
    throw Error('window closed');
  };
  send(create());
  await done();
  expect(list().topics[0].messages.at(-1)?.text).toBe('answer');
});

function deferred() {
  let resolve!: (r: AgentRunResult) => void;
  const wait = new Promise<AgentRunResult>((r) => {
    resolve = r;
  });
  return { wait, finish: () => resolve(result) };
}

it('answers alongside a real metered job and never signals a different request', async () => {
  const lock = deferred(),
    primary = new AbortController();
  const job = meterTurn(dir, 'codex', { kind: 'task' }, primary.signal, () => lock.wait);
  const { create, list, send, stop, done, adapters } = setup();
  try {
    const active = send(create('gemini'));
    const waiting = send(create('codex'));
    expect(active.phase).toBe('running');
    expect(waiting.phase).toBe('queued');
    stop(waiting);
    await done();
    expect(list().topics.find((t) => t.id === active.id)).toMatchObject({ phase: 'idle', tokens: 21, calls: 1 });
    expect(list().topics.find((t) => t.id === waiting.id)).toMatchObject({ phase: 'stopped', calls: 0 });
    expect(primary.signal.aborted).toBe(false);
    expect(adapters.codex.calls).toHaveLength(0);
    expect((await usageReport(dir)).today).toBe(2);
  } finally {
    lock.finish();
    await job;
  }
});

it('serializes named members on the same provider across projects and rechecks before dispatch', async () => {
  const lock = deferred();
  const { create, send, adapters, config, done, list } = setup(() => lock.wait);
  const a = send(create('gemini'));
  const b = send(create('gemini@review', other), 'secret', other);
  expect(a.phase).toBe('running');
  expect(b.note).toContain('同一账号');
  config.agents.gemini.model = 'changed';
  lock.finish();
  await done();
  expect(adapters['gemini@review'].calls).toHaveLength(0);
  expect(list(other).topics[0].phase).toBe('failed');
  expect((await usageReport(other)).today).toBe(0);
});

it('a cancelled job waiting on a consultation consumes no slot and does not cancel the consultation', async () => {
  const lock = deferred(),
    primary = new AbortController();
  const { create, send, done, list } = setup(() => lock.wait);
  send(create('gemini'));
  const work = vi.fn(async () => result);
  const job = meterTurn(dir, 'gemini@review', { kind: 'lead' }, primary.signal, work);
  primary.abort();
  await expect(job).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
  lock.finish();
  await done();
  expect(list().topics[0].messages.at(-1)?.text).toBe('answer');
  expect((await usageReport(dir)).today).toBe(1);
});

it('reserves only one final slot between primary and consultation, releases explicit preflight rejections', async () => {
  const { create, send, done, list } = setup((prompt) =>
    prompt.includes('blocked') ? { ok: false, dispatched: false } : result,
  );
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'balanced' });
  const topic = create();
  send(topic, 'blocked');
  await done();
  expect((await usageReport(dir)).today).toBe(0);
  send(topic, 'valid');
  await expect(meterTurn(dir, 'claude', { kind: 'lead' }, undefined, async () => result)).rejects.toThrow(/预算/);
  await done();
  expect(list().topics[0]).toMatchObject({ calls: 1, tokens: 21 });
  expect((await usageReport(dir)).records).toMatchObject([{ kind: 'consultation', taskId: topic.id }]);
  expect(() => send(topic)).toThrow(/预算/);
});

it('rechecks budget for queued work and ignores late replies after cancellation', async () => {
  const lock = deferred();
  const { create, send, stop, done, list } = setup(() => lock.wait);
  const active = send(create());
  const waiting = send(create('claude'));
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'balanced' });
  stop(active);
  lock.finish();
  await done();
  expect(list().topics.find((t) => t.id === active.id)).toMatchObject({
    phase: 'stopped',
    calls: 1,
    tokens: 21,
    messages: [{ role: 'user' }],
  });
  expect(list().topics.find((t) => t.id === waiting.id)).toMatchObject({
    phase: 'failed',
    calls: 0,
    note: expect.stringMatching(/预算/),
  });
  expect((await usageReport(dir)).records).toMatchObject([{ result: 'cancelled' }]);
});

it('keeps native IDs private and isolated per topic, even after a restart', async () => {
  let n = 0;
  const { fresh, create, send, done, list, adapters } = setup((_, opts) => ({
    ...result,
    sessionId: opts.resumeId ?? 'native-' + ++n,
  }));
  const a = create('claude'),
    b = create('claude');
  send(a, 'alpha');
  await done();
  send(b, 'beta');
  await done();
  expect(JSON.stringify(list())).not.toContain('native-1');
  const restored = fresh();
  restored.command(dir, {
    type: 'send',
    projectKey: projectKey(dir),
    id: a.id,
    fingerprint: a.member.fingerprint,
    text: 'next',
  });
  await vi.waitFor(() => expect(restored.busy).toBe(false));
  expect(adapters.claude.calls.map((c) => c.opts.resumeId)).toEqual([undefined, undefined, 'native-1']);
  expect(adapters.claude.calls[2].prompt).not.toContain('beta');
  expect(adapters.claude.calls[2].opts.mode).toBe('readonly');
});

it('retains partial drafts, isolates corrupt topics and does not resend interrupted jobs', async () => {
  const lock = deferred();
  const { center, fresh, create, send, stop, done, adapters } = setup(() => lock.wait);
  const topic = create();
  const key = projectKey(dir);
  const bad = create();
  const cid = randomUUID();
  center.leadDraft(dir, cid, 'old draft + quote');
  center.command(dir, { type: 'draft', id: topic.id, projectKey: key, text: 'unsent' });
  writeFileSync(join(workspacePaths(dir).consultations, bad.id + '.json'), '{');
  const book = fresh();
  expect(book.leadDraft(dir, cid)).toBe('old draft + quote');
  expect(book.command(dir, { type: 'list' })).toMatchObject({
    topics: [{ draft: 'unsent' }],
    warning: expect.any(String),
  });
  const active = send(topic);
  const afterCrash = fresh();
  expect(afterCrash.command(dir, { type: 'list' }).topics[0]).toMatchObject({ phase: 'interrupted' });
  expect(afterCrash.busy).toBe(false);
  stop(active);
  lock.finish();
  await done();
  expect(adapters.codex.calls).toHaveLength(1);
  expect(readFileSync(join(workspacePaths(dir).consultations, bad.id + '.json'), 'utf8')).toBe('{');
});

it('rejects stale IDs, removed members, replaced directories and local-only cloud requests', async () => {
  const { center, list, create, send, config } = setup();
  const topic = create();
  config.agents.codex.model = 'other';
  expect(() => send(topic)).toThrow(/接收方/);
  config.enabledAgents = ['gemini'];
  expect(() => send(topic)).toThrow();
  config.enabledAgents = ['codex'];
  saveUsageSettings(dir, { dailyLimit: 0, mode: 'local-only' });
  expect(() => send(topic)).toThrow();
  const old = projectKey(dir);
  renameSync(dir, dir + '-previous');
  mkdirSync(dir);
  expect(list().topics).toEqual([]);
  expect(() => center.command(dir, { type: 'delete', projectKey: old, id: topic.id })).toThrow();
});

it('accepts only explicit file bytes for the selected member and never forwards to a parser', async () => {
  const { center, create, adapters, done, list } = setup();
  const t = create();
  const command = {
    type: 'send' as const,
    id: t.id,
    projectKey: projectKey(dir),
    fingerprint: t.member.fingerprint,
    text: 'read',
  };
  const bytes = new TextEncoder().encode('only this text');
  expect(() => center.command(dir, { ...command, files: [{ name: 'secret.pdf', bytes }] })).toThrow();
  center.command(dir, { ...command, files: [{ name: 'a.txt', bytes }] });
  await done();
  expect(adapters.codex.calls[0].prompt).toContain('only this text');
  expect(adapters.claude.calls).toHaveLength(0);
  expect(JSON.stringify(list())).not.toContain('only this text');
});

it('only recreates context from completed turns in the same thread and isolates late stop', async () => {
  const { center, create, send, done, adapters } = setup();
  const a = create(),
    b = create();
  const first = send(a, 'keep this');
  await done();
  send(b, 'never share');
  await done();
  send(a, 'more');
  center.command(dir, { type: 'stop', id: a.id, projectKey: projectKey(dir), requestId: first.requestId! });
  await done();
  const { prompt, opts } = adapters.codex.calls.at(-1)!;
  expect(prompt).toContain('keep this');
  expect(prompt).not.toContain('never share');
  expect(opts.signal?.aborted).toBe(false);
  expect(opts.workerAccess).toBeUndefined();
  center.command(dir, { type: 'delete', id: b.id, projectKey: projectKey(dir) });
  expect(readdirSync(workspacePaths(dir).consultations)).toEqual([a.id + '.json']);
});

it('keeps metered read-only Gemini failures actionable without copying CLI output or retrying', async () => {
  const { create, send, done, list, adapters } = setup(() => ({
    ok:false, tokens:13650, exitCode:1, error:'sensitive-log-fragment', text:'partial-secret',
  }));
  send(create('gemini@review'));
  await done();
  const [topic] = list().topics;
  expect(topic).toMatchObject({phase:'failed', calls:1, tokens:13650});
  expect(topic.note).toContain('工具确认');
  expect(topic.note).toContain('Token');
  expect(JSON.stringify(topic)).not.toMatch(/sensitive-log|partial-secret/);
  expect(adapters['gemini@review'].calls).toHaveLength(1);
  expect(adapters['gemini@review'].calls[0].opts.mode).toBe('readonly');
  expect(adapters['gemini@review'].calls[0].opts.systemPrompt).toContain('不要运行终端命令');
});

it('rejects spoofed session, worker and path fields at the IPC boundary', () => {
  const valid = {
    type: 'send',
    projectKey: projectKey(dir),
    id: randomUUID(),
    fingerprint: 'a'.repeat(64),
    text: 'hello',
  };
  const validate = (extra: object) => validateIpc('hub:consultations', [dir, { ...valid, ...extra }]);
  validate({});
  for (const extra of [
    { resumeId: 'abc' },
    { workerAccess: 'full' },
    { id: '../x' },
    { signal: {} },
    { mode: 'worker' },
    { text: 'x'.repeat(16001) },
    { files: [{ path: 'x' }] },
  ])
    expect(() => validate(extra)).toThrow();
});
