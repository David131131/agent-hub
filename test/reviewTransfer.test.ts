import { it, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, existsSync } from 'node:fs';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';
import { Hub } from '../src/core/index.js';
import { projectKey as identity } from '../src/core/projectIdentity.js';
import { reviewRecord } from '../src/core/review.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { ConsultationCenter } from '../desktop/electron/consultations.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { appendSelection, reviewDestination, type ReviewAppend } from '../desktop/src/shared/reviewTransfer.js';
import type { ReviewSource } from '../desktop/src/shared/consultations.js';
import type { WorkState } from '../desktop/src/shared/workSessions.js';

const selected = '跨月退款可能算在消费月。';
const reply = '前文不带走。\n' + selected + '\n后文不带走。';
const draft = '保留当前排版。';
const native = '0197ea63-4dc7-7b61-9480-f1370d996a80';
const roots: string[] = [];
let projects: ProjectSessions;
afterEach(async () => {
  if (projects?.busy) {
    projects.stopAll();
    await vi.waitFor(() => expect(projects.busy).toBe(false), { timeout: 20000 });
  }
  vi.unstubAllEnvs();
  for (const folder of roots.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
});

async function setup() {
  const dir = makeRepo(),
    home = tempDir();
  roots.push(dir, home);
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'claude', enabledAgents: ['codex', 'claude'], review: false }),
  );
  let gate: Promise<void> | undefined;
  let serial = 0;
  const codex = new MockAdapter('codex', async (_, o) => {
    await gate;
    writeFileSync(join(o.cwd, 'ledger.txt'), 'v' + ++serial);
    return { text: 'done', tokens: 10, sessionId: native };
  });
  const claude = new MockAdapter('claude', () => ({ text: reply, tokens: 12, sessionId: 'review-session' }));
  const approvals = vi.fn(async () => true);
  let work: WorkCenter;
  async function open() {
    projects = new ProjectSessions(
      () => {},
      async (path) => Hub.open(path, { adapters: { codex, claude } }),
      async () => true,
    );
    await projects.open(dir);
    // Both members stay offline. Inject a mock only at the adapter boundary.
    Object.defineProperty(projects, 'consultations', {
      value: new ConsultationCenter(
        (path) => ({
          key: identity(path),
          statuses: [{ id: 'claude', name: 'Claude', auth: 'ok', installed: true }],
        }),
        () => ({ claude, codex }),
      ),
    });
    work = new WorkCenter(projects, approvals);
  }
  await open();
  const list = () => work.command(dir, { type: 'list' });
  const { projectKey, members } = list();
  const fingerprint = members.find((m) => m.id === 'codex')!.fingerprint;
  const create = () => work.command(dir, { type: 'create', projectKey, member: 'codex', fingerprint }).sessions[0];
  const { id } = create();
  const current = () => list().sessions.find((s) => s.id === id)!;
  const run = () => {
    const s = current();
    work.command(dir, {
      type: 'run',
      projectKey,
      id,
      fingerprint,
      text: '月报',
      lastId: s.rounds.at(-1)?.id,
      candidateId: s.candidateId,
    });
  };
  const finish = async () =>
    vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { timeout: 35000, interval: 30 });
  run();
  await finish();
  const round = current().rounds.at(-1)!;
  expect(round, round.message).toMatchObject({ phase: 'pending', canReview: true });
  const head = round.head!,
    candidateId = round.id;
  await work!.request(dir, { type: 'pinReview', projectKey, id, candidateId, head });
  const source: ReviewSource = { projectKey, sessionId: id, member: 'codex', fingerprint, candidateId, head };
  const discuss = () => projects.consultations;
  const reviewer = discuss()
    .command(dir, { type: 'list' })
    .members.find((m) => m.id === 'claude')!;
  const proposal = {
    type: 'create' as const,
    member: reviewer.id,
    fingerprint: reviewer.fingerprint,
    projectKey,
    reviewSource: source,
  };
  const topic = discuss().command(dir, proposal).topics[0];
  const topicId = topic.id;
  const topicNow = () =>
    discuss()
      .command(dir, { type: 'list' })
      .topics.find((t) => t.id === topicId)!;
  const question = '只看所选片段。';
  discuss().command(dir, { type: 'draft', id: topicId, projectKey, text: question });
  expect(claude.calls).toHaveLength(0);
  discuss().command(dir, { type: 'send', id: topicId, projectKey, text: question, fingerprint: reviewer.fingerprint });
  await vi.waitFor(() => expect(discuss().busy).toBe(false), { timeout: 5000 });
  const messages = topicNow().messages;
  expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: reply });
  const edit = (text: string) => work.command(dir, { type: 'draft', projectKey, id, text });
  edit(draft);
  const action: ReviewAppend = {
    type: 'appendReview',
    id,
    projectKey,
    candidateId,
    head,
    fingerprint,
    topicId,
    messageId: messages.at(-1)!.id,
    expectedDraft: draft,
    text: selected,
  };
  const append = (patch: Partial<ReviewAppend> = {}) => work.request(dir, { ...action, ...patch });
  return {
    dir,
    home,
    projectKey,
    open,
    list,
    topicNow,
    work: work!,
    discuss,
    current,
    create,
    source,
    proposal,
    append,
    action,
    run,
    edit,
    finish,
    codex,
    claude,
    approvals,
    hold() {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return release;
    },
  };
}
it('persists only a verified reply slice, never starts work, and keeps native continuity on explicit continuation', async () => {
  const a = await setup();
  await a.open();
  expect(a.topicNow().reviewSource).toEqual(a.source);
  expect(a.claude.calls[0].opts.mode).toBe('readonly');
  expect(a.claude.calls[0].prompt).not.toContain(a.source.sessionId);
  expect(a.claude.calls[0].prompt).not.toContain(a.source.fingerprint);
  const other = a.create();
  const written = await a.append();
  const next = draft + '\n\n' + selected;
  expect(written.sessions.find((s) => s.id === other.id)?.draft).toBe('');
  expect(a.current().draft).toBe(next);
  expect(a.codex.calls).toHaveLength(1);
  expect(a.claude.calls).toHaveLength(1);
  expect(a.approvals).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(a.topicNow())).not.toContain(native);
  await expect(a.append({ expectedDraft: next })).rejects.toThrow(/已有/);
  await a.open();
  expect(a.current().draft).toBe(next);
  expect(a.topicNow().messages.at(-1)?.text).toBe(reply);
  expect(existsSync(join(a.dir, 'ledger.txt'))).toBe(false);
  a.run();
  await a.finish();
  expect(a.codex.calls[1].opts.resumeId).toBe(native);
  await expect(a.append({ expectedDraft: '' })).rejects.toThrow(/上一版/);
  expect(a.current().draft).toBe('');
});
it('checks the saved message and binding again after asynchronous Git validation, including draft races', async () => {
  const a = await setup();
  const { id, topicId } = a.action;
  const other = a.create();
  a.discuss().command(a.dir, { type: 'rename', projectKey: a.projectKey, id: topicId, title: '月报' });
  for (const patch of [
    { id: other.id },
    { projectKey: '1'.repeat(64) },
    { head: '1'.repeat(40) },
    { fingerprint: '1'.repeat(64) },
    { candidateId: '20260101-110000-0000' },
    { messageId: randomUUID() },
    { topicId: randomUUID() },
    { messageId: a.topicNow().messages[0].id, text: '只看所选片段。' },
    { text: '伪造的意见' },
    { expectedDraft: '旧的草稿' },
  ])
    await expect(a.append(patch)).rejects.toThrow();
  const quote = {
    type: 'verifyReviewQuote' as const,
    projectKey: a.projectKey,
    id: topicId,
    messageId: a.action.messageId,
    text: selected,
  };
  const rev = a.discuss().command(a.dir, { type: 'list' }).revision;
  expect(a.discuss().command(a.dir, quote).revision).toBe(rev);
  expect(() => a.discuss().command(a.dir, { ...quote, text: '伪造' })).toThrow();
  expect(() => a.discuss().command(a.dir, { ...quote, projectKey: 'a'.repeat(64) })).toThrow();
  const changed = a.append();
  a.edit('刚写好的草稿');
  await expect(changed).rejects.toThrow(/草稿/);
  expect(a.current().draft).toBe('刚写好的草稿');
  a.edit(draft);
  const deleted = a.append();
  a.discuss().command(a.dir, { type: 'delete', projectKey: a.projectKey, id: topicId });
  await expect(deleted).rejects.toThrow();
  expect(() => a.discuss().command(a.dir, quote)).toThrow();
  expect(a.current()).toMatchObject({ id, draft });
  expect(a.codex.calls).toHaveLength(1);
  expect(a.claude.calls).toHaveLength(1);
});
it('rejects external candidate edits, switched directories and forged review origins', async () => {
  const a = await setup();
  for (const patch of [
    { sessionId: randomUUID() },
    { member: 'claude' as const },
    { projectKey: 'f'.repeat(64) },
    { head: 'f'.repeat(40) },
    { fingerprint: '0'.repeat(64) },
  ]) {
    expect(() => a.discuss().command(a.dir, { ...a.proposal, reviewSource: { ...a.source, ...patch } })).toThrow();
  }
  expect(() =>
    validateIpc('hub:consultations', [a.dir, { ...a.proposal, reviewSource: { ...a.source, cwd: a.dir } }]),
  ).toThrow();
  expect(() => validateIpc('hub:workSessions', [a.dir, { ...a.action, send: true }])).toThrow();
  expect(() => validateIpc('hub:workSessions', [a.dir, a.action])).not.toThrow();
  const file = join(reviewRecord(a.source.candidateId).target, 'ledger.txt');
  writeFileSync(file, 'external');
  await expect(a.append()).rejects.toThrow();
  expect(readFileSync(file, 'utf8')).toBe('external');
  expect(a.current().draft).toBe(draft);
  const old = a.dir + '-previous';
  renameSync(a.dir, old);
  roots.push(old);
  mkdirSync(a.dir);
  await expect(a.append()).rejects.toThrow();
});
it('can append during a later active turn without steering, resending or changing native IDs', async () => {
  const a = await setup();
  const release = a.hold();
  try {
    a.run();
    await vi.waitFor(() => expect(a.codex.calls.length).toBe(2), { timeout: 18000 });
    await a.append({ expectedDraft: '' });
    expect(a.current().draft).toBe(selected);
    expect(a.current().rounds.at(-1)?.guidance).toBeUndefined();
    expect(a.codex.calls[1].prompt).not.toContain(selected);
    expect(a.claude.calls).toHaveLength(1);
  } finally {
    release();
    await a.finish();
  }
  expect(a.current().draft).toBe(selected);
});
it('keeps edge whitespace, fails closed on length, repeated, empty or invalid selection', () => {
  expect(appendSelection('old  ', ' line ')).toBe('old  \n\n line ');
  expect(appendSelection('a'.repeat(15997), 'b')).toHaveLength(16000);
  for (const value of ['', ' ', 'a', 'b'.repeat(16000), '\0']) expect(() => appendSelection('a', value)).toThrow();
});
it('does not fall back to a session with the same display title or a changed worker', () => {
  const source: ReviewSource = {
    sessionId: 'first',
    projectKey: 'p',
    member: 'codex',
    fingerprint: 'v1',
    candidateId: 'r',
    head: 'head',
  };
  const member = {
    id: 'codex' as const,
    label: 'Codex',
    fingerprint: 'v1',
    engine: 'native' as const,
    resume: 'native' as const,
  };
  const state: WorkState = {
    projectKey: 'p',
    revision: 1,
    members: [member],
    sessions: [
      {
        id: 'first',
        title: '月报',
        updated: 1,
        draft: '',
        member,
        candidateId: 'r',
        rounds: [
          {
            phase: 'pending',
            prompt: '月报',
            started: 1,
            ended: 2,
            canReview: true,
            head: 'head',
            id: 'r',
            taskId: 'work',
            message: '',
            files: [],
            checks: [],
            activity: [],
          },
        ],
      },
    ],
  };
  const s = state.sessions[0];
  expect(reviewDestination(state, source)).toBe(s);
  for (const change of [
    { id: 'other' },
    { blocked: 'closed' },
    { candidateId: 'updated' },
    { member: { ...member, fingerprint: 'changed' } },
  ])
    expect(() => reviewDestination({ ...state, sessions: [{ ...s, ...change }] }, source)).toThrow();
  expect(() => reviewDestination({ ...state, members: [{ ...member, fingerprint: 'changed' }] }, source)).toThrow();
  expect(() => reviewDestination({ ...state, projectKey: 'new' }, source)).toThrow();
  s.rounds[0].phase = 'published';
  expect(() => reviewDestination(state, source)).toThrow();
});

it('only creates new work from a verified ordinary suggestion by the same member, without a native resume', async () => {
  const a = await setup();
  const worker = a.list().members.find(m=>m.id==='claude')!;
  const projectKey = a.projectKey;
  const create = {type:'create' as const,projectKey,member:worker.id,fingerprint:worker.fingerprint};
  const initial = a.list().sessions.length;
  const fromReview = {topicId:a.topicNow().id,messageId:a.action.messageId,text:selected};
  expect(()=>a.work.command(a.dir,{...create,suggestion:fromReview})).toThrow();
  const center = a.discuss();
  const topic = center.command(a.dir,{...a.proposal,reviewSource:undefined}).topics[0];
  center.command(a.dir,{type:'send',projectKey,id:topic.id,fingerprint:topic.member.fingerprint,text:'讨论建议'});
  await vi.waitFor(()=>expect(center.busy).toBe(false));
  const row=center.command(a.dir,{type:'list'}).topics.find(t=>t.id===topic.id)!;
  const suggestion={topicId:topic.id,messageId:row.messages.at(-1)!.id,text:selected};
  expect(()=>a.work.command(a.dir,{...create,suggestion:{...suggestion,text:'伪造的建议'}})).toThrow();
  expect(()=>a.work.command(a.dir,{...create,suggestion,member:'codex',fingerprint:a.source.fingerprint})).toThrow();
  expect(a.list().sessions).toHaveLength(initial);
  const result=a.work.command(a.dir,{...create,suggestion}).sessions[0];
  expect(result).toMatchObject({draft:selected,rounds:[],member:{id:'claude'}});
  expect(result.candidateId).toBeUndefined();
  expect(a.current().draft).toEqual(draft);
  expect(a.claude.calls).toHaveLength(2);
  expect(a.codex.calls).toHaveLength(1);
});
