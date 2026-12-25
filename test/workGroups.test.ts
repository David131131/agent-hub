import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { saveUsageSettings } from '../src/core/usageStore.js';
import { reviewRecord } from '../src/core/review.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';
import type { WorkVersions } from '../desktop/src/shared/workSessions.js';

let home: string, dir: string, projects: ProjectSessions, center: WorkCenter, codex: MockAdapter;
let projectKey: string, fingerprint: string, a: string, b: string, groupId: string;
let handler: ConstructorParameters<typeof MockAdapter>[1];
const list = () => center.command(dir, { type: 'list' });
const session = (id: string) => list().sessions.find((s) => s.id === id)!;
const versions = (): WorkVersions => [session(a).candidateId ?? null, session(b).candidateId ?? null];
const invite = (afterFirst = false) => {
  groupId = center.command(dir, {
    type: 'invite',
    id: a,
    peerId: b,
    projectKey,
    versions: versions(),
    tasks: ['筛选逻辑', '回归测试'],
    afterFirst,
  }).groups![0].id;
};
const run = (id: string, text: string, evidence?: { runId: string; head: string; bytes: Uint8Array }) => {
  const s = session(id);
  center.command(dir, {
    type: 'run',
    projectKey,
    id,
    groupId: groupId || undefined,
    fingerprint,
    lastId: s.rounds.at(-1)?.id,
    candidateId: s.candidateId,
    text,
    evidence,
  });
};
const stop = (id: string) =>
  center.command(dir, { type: 'stop', projectKey, id, requestId: session(id).rounds.at(-1)!.id });
const finish = () =>
  vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { interval: 40, timeout: 25000 });
const combine = async () => {
  center.command(dir, { type: 'combine', id: a, projectKey, groupId, versions: versions() });
  await finish();
  return list().groups![0].combination!;
};
const open = async () => {
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex } }),
    async () => true,
  );
  await projects.open(dir);
  center = new WorkCenter(projects, async () => true);
};
beforeEach(async () => {
  home = tempDir();
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false }));
  handler = (prompt, { cwd, resumeId }) => {
    writeFileSync(join(cwd, prompt.endsWith('A') ? 'filter.ts' : 'test.ts'), prompt.slice(-6));
    return { text: 'done', sessionId: resumeId ?? randomUUID(), tokens: 9 };
  };
  codex = new MockAdapter('codex', (p, o) => handler(p, o));
  await open();
  const state = list();
  projectKey = state.projectKey;
  fingerprint = state.members.find((m) => m.id === 'codex')!.fingerprint;
  const create = () => center.command(dir, { type: 'create', projectKey, member: 'codex', fingerprint }).sessions[0].id;
  a = create();
  b = create();
  groupId = '';
});
afterEach(async () => {
  projects.stopAll();
  await finish();
  vi.unstubAllEnvs();
  for (const p of [dir, home]) rmSync(p, { force: true, recursive: true, maxRetries: 3 });
});

it('runs two native writers in distinct checkouts, combines immutable inputs, reloads, accepts and undoes', async () => {
  invite();
  run(a, 'logic A');
  run(b, 'tests B');
  expect(center.progress()[dir].others).toHaveLength(1);
  expect(() => projects.assertFree(dir)).toThrow();
  await finish();
  for (const id of [a, b]) {
    const last = session(id).rounds.at(-1)!;
    expect(last, last.message).toMatchObject({ phase: 'pending', calls: 1, tokens: 9 });
  }
  expect(new Set(codex.calls.map((c) => c.opts.cwd)).size).toBe(2);
  const combo = await combine();
  expect(combo, combo.message).toMatchObject({ phase: 'pending', canReview: true });
  expect(combo.files.sort()).toEqual(['filter.ts', 'test.ts']);
  expect(existsSync(join(dir, 'filter.ts'))).toBe(false);
  await open();
  expect(list().groups![0].combination?.id).toBe(combo.id);
  expect(reviewRecord(combo.id).run.results).toHaveLength(2);
  await projects.decide(dir, combo.id, combo.head!, 'accept');
  expect(existsSync(join(dir, 'filter.ts')) && existsSync(join(dir, 'test.ts'))).toBe(true);
  await projects.decide(dir, combo.id, combo.head!, 'undo');
  expect(existsSync(join(dir, 'filter.ts')) || existsSync(join(dir, 'test.ts'))).toBe(false);
  expect(codex.calls).toHaveLength(2);
}, 45000);

it('waits for the required result, inherits files but never the source thread, and invalidates older reviews', async () => {
  invite(true);
  expect(() => run(b, 'tests B')).toThrow();
  run(a, 'logic A');
  await finish();
  run(b, 'tests B');
  await finish();
  expect(session(b).rounds[0].from).toBe(session(a).rounds[0].head);
  expect(codex.calls[1].opts.resumeId).toBeUndefined();
  expect(existsSync(join(codex.calls[1].opts.cwd, 'filter.ts'))).toBe(true);
  const old = await combine();
  expect(old, old.message).toMatchObject({ phase: 'pending' });
  run(a, 'changed A');
  await finish();
  expect(list().groups![0].combination?.stale).toBe(true);
  await expect(projects.decide(dir, old.id, old.head!, 'accept')).rejects.toThrow();
  expect(existsSync(join(dir, 'filter.ts'))).toBe(false);
}, 50000);

it('pins the exact invitation even while the inviter advances and keeps both sides on conflict', async () => {
  handler = (p, { cwd, resumeId }) => {
    writeFileSync(join(cwd, 'x.txt'), p.slice(-6));
    return { sessionId: resumeId ?? randomUUID() };
  };
  run(a, 'original');
  await finish();
  invite();
  run(a, 'second');
  await finish();
  run(b, 'differ');
  await finish();
  expect(session(b).rounds[0].from).toBe(session(a).rounds[0].head);
  const combo = await combine();
  expect(combo, combo.message).toMatchObject({ phase: 'conflict', overlaps: ['x.txt'] });
  expect(existsSync(join(dir, 'x.txt'))).toBe(false);
  for (const id of combo.inputs) expect(existsSync(join(reviewRecord(id).target, 'x.txt'))).toBe(true);
}, 50000);

it('keeps references draft-only and requires acceptance for a transfer even after reopening', async () => {
  run(a, 'logic A');
  await finish();
  invite();
  const scope = { projectKey, id: a, groupId, versions: versions() };
  expect(() => center.command(dir, { ...scope, type: 'reference', text: 'password: unsafe' })).toThrow();
  center.command(dir, { ...scope, type: 'reference', text: 'keep filters' });
  center.command(dir, { ...scope, type: 'offer', text: 'test cases' });
  expect(() => run(a, 'blocked')).toThrow();
  expect(() => run(b, 'blocked')).toThrow();
  await open();
  const answer = { ...scope, id: b, type: 'answer' as const, candidateId: session(a).candidateId!, accept: true };
  center.command(dir, answer);
  expect(() => center.command(dir, answer)).toThrow();
  expect(session(b).draft).toBe('keep filters\n\ntest cases');
  expect(() => run(a, 'blocked')).toThrow();
  expect(codex.calls).toHaveLength(1);
  run(b, 'tests B');
  await finish();
  const next = session(b).rounds[0];
  expect(next, next.message).toMatchObject({ phase: 'pending', continuity: 'new' });
  expect(codex.calls[1].opts.resumeId).toBeUndefined();
  await projects.decide(dir, next.id, next.head!, 'accept');
  expect(existsSync(join(dir, 'filter.ts'))).toBe(true);
}, 40000);

it('retains a dirty source checkout and refuses to transfer it through the desktop entry', async () => {
  run(a, 'logic A');
  await finish();
  invite();
  const scope = { projectKey, id: a, groupId, versions: versions() };
  const path = join(codex.calls[0].opts.cwd, 'unsaved.txt');
  const offer = { ...scope, type: 'offer' as const, text: 'please continue' };
  await center.request(dir, offer);
  writeFileSync(path, 'keep me');
  await expect(
    center.request(dir, { ...scope, id: b, type: 'answer', candidateId: session(a).candidateId!, accept: true }),
  ).rejects.toThrow(/未保存/);
  expect(existsSync(path)).toBe(true);
  expect(session(b).draft).toBe('');
  expect(codex.calls.length).toBe(1);
}, 30000);

it('keeps single-work preview evidence on its current candidate and rejects cross-session or stale screenshots', async () => {
  run(a, 'logic A');
  await finish();
  const result = session(a).rounds.at(-1)!;
  const bytes = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const evidence = { head: result.head!, runId: result.id, bytes };
  expect(() => run(b, 'bad B', evidence)).toThrow();
  expect(() => run(a, 'bad A', { ...evidence, head: '0'.repeat(40) })).toThrow();
  expect(() => run(a, 'bad A', { ...evidence, bytes: Uint8Array.from([0, 1]) })).toThrow();
  const plain = handler;
  let stored = '';
  handler = (p,o) => {
    stored=o.images?.[0] ?? '';
    if(!stored || !existsSync(stored)) throw Error('missing image');
    return plain(p,o);
  };
  run(a, 'continue A', evidence);
  await finish();
  expect(session(a).rounds.at(-1)?.phase).toBe('pending');
  expect(stored).not.toBe('');
  expect(existsSync(stored)).toBe(false);
  expect(() => run(a, 'again A', evidence)).toThrow();
  expect(codex.calls).toHaveLength(2);
},30000);

it('only submits the approved combination PNG to its chosen member on this turn', async () => {
  invite();
  run(a, 'logic A');
  run(b, 'tests B');
  await finish();
  const result = await combine();
  expect(result.phase, result.message).toBe('pending');
  const bytes = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const evidence = { head: result.head!, runId: result.id, bytes };
  expect(() => run(b, 'bad B', { ...evidence, head: 'a'.repeat(40) })).toThrow();
  expect(() => run(b, 'bad B', { ...evidence, bytes: Uint8Array.from([0, 1]) })).toThrow();
  let attached = '';
  const plain = handler;
  handler = (p, o) => {
    attached = o.images?.[0] ?? '';
    if (!existsSync(attached)) throw Error('missing image');
    return plain(p, o);
  };
  run(b, 'change B', evidence);
  await finish();
  expect(session(b).rounds.at(-1)?.phase).toBe('pending');
  expect(attached).not.toBe('');
  expect(existsSync(attached)).toBe(false);
  expect(JSON.stringify(list())).not.toContain(attached);
  expect(() => run(a, 'again A', evidence)).toThrow();
  expect(codex.calls).toHaveLength(3);
}, 50000);

it('release on assistance lets the peer finish, and the answer returns only to its original CLI', async () => {
  const first = randomUUID();
  handler = (p, { resumeId, cwd }) => {
    if (p.endsWith('logic A'))
      return {
        sessionId: first,
        text: 'AGENT_HUB_REQUEST {"kind":"choice","question":"范围？","options":["全部","仅活跃"]}',
      };
    writeFileSync(join(cwd, resumeId ? 'scope.txt' : 'peer.txt'), 'done');
    return { sessionId: resumeId ?? randomUUID() };
  };
  invite();
  run(a, 'logic A');
  await vi.waitFor(() => expect(projects.states[0].requests?.length).toBe(1), { timeout: 16000 });
  const card = projects.states[0].requests![0];
  expect(card.repairId).toBe(session(a).rounds[0].id);
  expect(center.searchStatus(dir,a)).toBe('waiting');
  run(b, 'tests B');
  await vi.waitFor(() => expect(session(b).rounds.at(-1)?.ended).toBeTruthy(), { timeout: 16000 });
  expect(session(b).rounds[0].phase).toBe('pending');
  expect(session(a).rounds[0].phase).toBe('waiting');
  await projects.respond(
    dir,
    projects.states[0].conversationId,
    { id: card.id, action: 'answer', selection: [1] },
    async () => 'worktree',
  );
  await finish();
  expect(codex.calls).toHaveLength(3);
  expect(codex.calls[2].opts.resumeId).toBe(first);
  expect(codex.calls[2].prompt).toContain('仅活跃');
  expect(session(a).rounds[0]).toMatchObject({ phase: 'pending', continuity: 'verified', calls: 2 });
}, 45000);

it('cancels a queued writer without a second reservation when concurrency is one', async () => {
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false, concurrency: 1 }),
  );
  await open();
  let release!: () => void;
  const plain = handler;
  handler = async (p, o) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return plain(p, o);
  };
  invite();
  run(a, 'logic A');
  try {
    await vi.waitFor(() => expect(codex.calls).toHaveLength(1), { timeout: 14000 });
    run(b, 'tests B');
    await vi.waitFor(() => expect(session(b).rounds[0].phase).toBe('waiting'), { timeout: 14000 });
    expect(center.searchStatus(dir,b)).toBe('queued');
    stop(b);
    await vi.waitFor(() => expect(session(b).rounds[0].calls).toBe(0), { timeout: 8000 });
    expect(codex.calls).toHaveLength(1);
  } finally {
    release?.();
  }
  await finish();
  expect(session(a).rounds[0].phase).toBe('pending');
}, 50000);

it('blocks failed combined checks, allows discard and keeps both member candidates', async () => {
  handler = (p, { cwd }) => {
    writeFileSync(join(cwd, p.endsWith('A') ? 'bad.json' : 'ok.json'), p.endsWith('A') ? '{' : '{}');
    return { sessionId: randomUUID() };
  };
  invite();
  run(a, 'logic A');
  run(b, 'tests B');
  await finish();
  const combo = await combine();
  expect(combo, combo.message).toMatchObject({ phase: 'failed', verification: 'failed' });
  await expect(projects.decide(dir, combo.id, combo.head!, 'accept')).rejects.toThrow();
  await projects.decide(dir, combo.id, combo.head!, 'discard');
  expect(list().groups![0].combination?.phase).toBe('discarded');
  for (const id of combo.inputs) expect(reviewRecord(id).d.outcome).toBe('pending');
}, 45000);

it('enforces a single remaining call even with concurrently confirmed work', async () => {
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 1 });
  invite();
  run(a, 'logic A');
  run(b, 'tests B');
  await finish();
  expect(codex.calls).toHaveLength(1);
  expect(list().sessions.filter((s) => s.candidateId)).toHaveLength(1);
  expect(list().remaining).toBe(0);
}, 35000);

it('keeps peer work running and excludes project changes after an independent stop', async () => {
  let finishPeer!: () => void;
  handler = async (p, { signal, cwd }) => {
    if (p.endsWith('A'))
      await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }));
    else
      await new Promise<void>((resolve) => {
        finishPeer = resolve;
      });
    writeFileSync(join(cwd, 'only.ts'), 'one');
    return { sessionId: randomUUID() };
  };
  invite();
  run(a, 'logic A');
  run(b, 'tests B');
  try {
    await vi.waitFor(() => expect(codex.calls).toHaveLength(2), { timeout: 12000 });
    stop(a);
    await vi.waitFor(() => expect(session(a).rounds[0].phase).toBe('stopped'), { timeout: 8000 });
    expect(center.progress()[dir].id).toBe(b);
    expect(() => projects.assertFree(dir)).toThrow();
  } finally {
    finishPeer?.();
  }
  await finish();
  expect(session(b).rounds[0].phase).toBe('pending');
}, 40000);
