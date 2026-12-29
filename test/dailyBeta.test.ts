import { getHistoricalRunDetail, listHistoricalRuns } from '../desktop/electron/runs.js';
import { WorkspaceIndex } from '../desktop/electron/workspaceSearch.js';
import { pointFor, returnNotice, parsePoint } from '../desktop/src/components/consultations/returnPoint.js';
import { preferences, type Entry } from '../desktop/src/components/consultations/sessions.js';
import type { ConsultationState } from '../desktop/src/shared/consultations.js';
import { nextWork } from '../desktop/src/components/workSessions/followUp.js';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { Hub } from '../src/core/index.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

let dir: string, home: string, projects: ProjectSessions, work: WorkCenter, codex: MockAdapter;
let id: string, projectKey: string, fingerprint: string;
const session = () => work.command(dir, { type: 'list' }).sessions.find(s => s.id === id)!;
const read = (path: string) => readFileSync(join(path, 'README.md'), 'utf8');
async function reopen() {
  projects = new ProjectSessions(() => {}, async path => Hub.open(path, {
    adapters: { codex, claude: new MockAdapter('claude', () => { throw Error('unexpected Lead call'); }) },
  }), async () => true);
  await projects.open(dir);
  work = new WorkCenter(projects, async () => true);
}
async function phase(text: string) {
  const prev = session();
  work.command(dir, {
    type: 'run', id, projectKey, fingerprint, text,
    lastId: prev.rounds.at(-1)?.id, candidateId: prev.candidateId,
  });
  await vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { interval: 50, timeout: 30000 });
  const round = session().rounds.at(-1)!;
  expect(round, round.message).toMatchObject({ phase: 'pending', calls: 1 });
  return round;
}
beforeEach(async () => {
  dir = makeRepo();
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ enabledAgents: ['codex', 'claude'], lead: 'claude', review: false }));
  const nativeId = randomUUID();
  codex = new MockAdapter('codex', (_, { cwd }) => {
    writeFileSync(join(cwd, 'README.md'), codex.calls.length === 1 ? 'theme\n' : 'theme and mobile\n');
    return { text: 'done', sessionId: nativeId };
  });
  await reopen();
  const state = work.command(dir, { type: 'list' });
  projectKey = state.projectKey;
  fingerprint = state.members.find(m => m.id === 'codex')!.fingerprint;
  id = work.command(dir, { type: 'create', member: 'codex', projectKey, fingerprint }).sessions[0].id;
});
afterEach(async () => {
  if (projects?.hasWorkSession(dir)) {
    projects.stopAll();
    await vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { timeout: 10000 });
  }
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
});

const all = () => work.command(dir, { type: 'list' });
const note = 'Continue tomorrow. Keep the existing timer.';
const save = (text: string, target = id) => work.command(dir, { type: 'draft', id: target, text, projectKey });

it('returns to an accepted version, then starts afresh without forwarding receipts, notes or other drafts', async () => {
  const initial = await phase('Add a theme');
  save(note);
  const index = new WorkspaceIndex(undefined,async () => [{path:dir,projectKey,name:'Garden',
    isGit:true,hasLocalConfig:false,hasProjectMd:false,runCount:0,source:'recent' as const}]);
  const attention=()=>index.search({query:'',attention:true});
  const entry={key:'work:'+id,page:'work',id} as Entry;
  const state={projectKey} as ConsultationState;
  const point=pointFor(entry,state,all());
  expect(point).toMatchObject({result:initial.id,head:initial.head,phase:'pending'});
  expect(JSON.stringify(point)).not.toContain(note);
  const prefs=preferences(JSON.stringify({recent:[entry.key],point}));
  expect(returnNotice(prefs,entry,state,all())).toBeUndefined();
  expect(returnNotice(prefs,entry,state,{...all(), members:[]})).toContain('成员');
  expect(parsePoint({...point,key:'work:../../other'})).toBeUndefined();
  expect((await attention()).rows).toMatchObject([{id,attention:{type:'review',roundId:initial.id,head:initial.head}}]);
  expect(nextWork(all(), session())).toBeUndefined();
  await projects.decide(dir, initial.id, initial.head!, 'accept');
  await reopen();
  expect(returnNotice(prefs,entry,state,all())).toContain('采纳');
  expect((await attention()).total).toBe(0); // Cached session on disk can still say pending.
  const start = nextWork(all(), session())!;
  expect(start).toMatchObject({ source: { phase: 'published', head: initial.head, runId: initial.id } });
  const newest = work.command(dir, start).sessions[0];
  expect(newest).toMatchObject({ member: session().member, draft: '', rounds: [], followUpOf: start.source });
  expect(newest.id).not.toBe(id);
  expect(newest.candidateId).toBeUndefined();
  expect(newest.forkedFrom).toBeUndefined();
  expect(work.command(dir, start).sessions[0].id).toBe(newest.id);
  save('A new note', newest.id);
  await reopen();
  expect(work.command(dir, start).sessions[0].draft).toBe('A new note');
  expect(() => work.command(dir, { ...start, expectedNote: note })).toThrow();
  expect(session().draft).toBe(note);
  expect(all().sessions).toHaveLength(2);
  expect(codex.calls).toHaveLength(1);
  id = newest.id;
  const next = await phase('Improve the layout');
  expect(next.from).toBe(initial.head);
  expect(codex.calls[1].opts.resumeId).toBeUndefined();
  expect(codex.calls[1].opts.cwd).not.toBe(codex.calls[0].opts.cwd);
  expect(read(dir)).toBe('theme\n');
}, 60000);

it('pins the original note, status, member and project across an undo and a restart', async () => {
  const initial = await phase('Add a theme');
  await projects.decide(dir, initial.id, initial.head!, 'accept');
  save(note);
  await reopen();
  const before = nextWork(all(), session(), note)!;
  expect(before).toBeDefined();
  for (const invalid of [
    { ...before, projectKey: randomUUID() },
    { ...before, fingerprint: randomUUID() },
    { ...before, source: { ...before.source, head: '1'.repeat(40) } },
    { ...before, expectedNote: 'an earlier note' },
  ]) expect(() => work.command(dir, invalid)).toThrow();
  await projects.decide(dir, initial.id, initial.head!, 'undo');
  expect(() => work.command(dir, before)).toThrow();
  await reopen();
  const after = nextWork(all(), session(), note)!;
  const follow = work.command(dir, after).sessions[0];
  expect(follow).toMatchObject({ draft: note, followUpOf: { phase: 'reverted' } });
  expect(session().draft).toBe(note);
  expect(all().sessions).toHaveLength(2);
  expect(read(dir)).toBe('# test\n');
  expect(codex.calls).toHaveLength(1);
}, 60000);

it('links two deliveries by their actual source even with cached history and later acceptance', async () => {
  const first = await phase('Add theme switching');
  const row = (runId: string) => listHistoricalRuns(dir).find(r => r.runId === runId)!;
  const old = row(first.id);
  expect(old).toMatchObject({ singleWork: { member: 'codex', head: first.head } });
  expect(old.hasSuccessor).toBeUndefined();
  expect(getHistoricalRunDetail(first.id)?.unconfirmedWork).toBeUndefined();
  const second = await phase('Improve the buttons on phones');
  expect(row(first.id).hasSuccessor).toBe(true);
  expect(getHistoricalRunDetail(first.id)?.unconfirmedWork).toBe(true);
  expect(row(second.id).hasSuccessor).toBeUndefined();
  expect(getHistoricalRunDetail(second.id)?.unconfirmedWork).toBeUndefined();
  // Rebuilding from cached rows must not leave a permanent "newer" flag,
  // or let another session's handoff suppress its source candidate.
  const planPath = join(home, 'runs', second.id, 'plan.json');
  const original = readFileSync(planPath, 'utf8');
  const altered = JSON.parse(original);
  for (const change of [
    { workSessionId: randomUUID() },
    { workSourceOwner: randomUUID() },
    { desktopRepairSource: { ...altered.desktopRepairSource, candidateKey: '0'.repeat(64) } },
    { desktopRepairSource: { ...altered.desktopRepairSource, head: '0'.repeat(40) } },
  ]) {
    writeFileSync(planPath, JSON.stringify({ ...altered, ...change }, null, 2));
    expect(row(first.id).hasSuccessor).toBeUndefined();
  }
  writeFileSync(planPath, original);
  const resultPath = join(home, 'runs', second.id, 'result.json');
  const resultText = readFileSync(resultPath, 'utf8');
  const otherMember = JSON.parse(resultText);
  otherMember.results[0].agent = 'claude';
  writeFileSync(resultPath, JSON.stringify(otherMember));
  expect(row(first.id).hasSuccessor).toBeUndefined();
  writeFileSync(resultPath, resultText);
  expect(row(first.id).hasSuccessor).toBe(true);
  await projects.decide(dir, second.id, second.head!, 'accept');
  expect(row(first.id).hasSuccessor).toBe(true);
  expect(row(second.id)).toMatchObject({ outcome: 'completed', singleWork: { head: second.head } });
  expect(getHistoricalRunDetail(first.id)?.unconfirmedWork).toBe(true);
  expect(codex.calls).toHaveLength(2);
}, 60000);
