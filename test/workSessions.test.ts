import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { writeFileSync, readFileSync, existsSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { Hub, type AgentRunOptions, type AgentRunResult } from '../src/core/index.js';
import { saveUsageSettings } from '../src/core/usageStore.js';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import { reviewRecord } from '../src/core/review.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';

const native = '0197ea63-4dc7-7b61-9480-f1370d996a80';
let home: string, dir: string, center: WorkCenter, projects: ProjectSessions;
let fingerprint: string, id: string, projectKey: string;
let codex: MockAdapter;
let handler: (o: AgentRunOptions) => Partial<AgentRunResult> | Promise<Partial<AgentRunResult>>;
let allow: boolean;
let approvals: number;
const list = () => center.command(dir, { type: 'list' });
const latest = () => list().sessions[0].rounds.at(-1)!;
function submit(text = 'write') {
  const s = list().sessions[0];
  return center.command(dir, {
    type: 'run',
    id,
    projectKey,
    fingerprint,
    text,
    lastId: s.rounds.at(-1)?.id,
    candidateId: s.candidateId,
  });
}
async function reopen() {
  projects = new ProjectSessions(
    () => {},
    async (path) =>
      Hub.open(path, {
        adapters: {
          codex,
          claude: new MockAdapter('claude', () => {
            throw Error('unexpected fallback');
          }),
        },
      }),
    async () => true,
  );
  await projects.open(dir);
  center = new WorkCenter(projects, async () => {
    approvals++;
    return allow;
  });
}
async function finish() {
  await vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { interval: 35, timeout: 18000 });
  return latest();
}
beforeEach(async () => {
  home = tempDir();
  dir = makeRepo();
  allow = true;
  approvals = 0;
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'claude', enabledAgents: ['codex', 'claude'], review: false }),
  );
  handler = ({ cwd }) => {
    writeFileSync(join(cwd, 'feature.txt'), 'hello');
    return { sessionId: native, text: 'done', tokens: 8 };
  };
  codex = new MockAdapter('codex', (_, o) => handler(o));
  await reopen();
  const state = list();
  projectKey = state.projectKey;
  fingerprint = state.members.find((m) => m.id === 'codex')!.fingerprint;
  id = center.command(dir, { type: 'create', member: 'codex', projectKey, fingerprint }).sessions[0].id;
});
afterEach(async () => {
  if (projects?.hasWorkSession(dir)) {
    projects.stopAll();
    await finish();
  }
  vi.unstubAllEnvs();
  for (const path of [home, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
});
it('keeps a private native binding across restart, reviews the entire chain and undoes it', async () => {
  submit();
  const first = await finish();
  expect(first, first.message).toMatchObject({ phase: 'pending', continuity: 'new', calls: 1, files: ['feature.txt'] });
  expect(JSON.stringify(list())).not.toContain(native);
  expect(existsSync(join(dir, 'feature.txt'))).toBe(false);
  const previous = reviewRecord(first.id).target;
  center.command(dir, { type: 'draft', id, projectKey, text: 'append' });
  await reopen();
  expect(list().sessions[0].draft).toBe('append');
  handler = ({ cwd }) => {
    writeFileSync(join(cwd, 'second.txt'), 'world');
    return { sessionId: native, text: 'done' };
  };
  submit('append');
  const second = await finish();
  expect(second, second.message).toMatchObject({
    phase: 'pending',
    continuity: 'verified',
    from: first.head,
    files: ['second.txt'],
  });
  expect(codex.calls[1].opts).toMatchObject({ mode: 'worker', cwd: codex.calls[0].opts.cwd, resumeId: native });
  expect(existsSync(join(previous, 'second.txt'))).toBe(false);
  expect(readFileSync(join(previous, 'feature.txt'), 'utf8')).toBe('hello');
  await projects.decide(dir, first.id, first.head!, 'discard');
  expect(existsSync(codex.calls[0].opts.cwd)).toBe(true);
  await projects.decide(dir, second.id, second.head!, 'accept');
  expect(latest().phase).toBe('published');
  expect(existsSync(codex.calls[0].opts.cwd)).toBe(false);
  expect(readFileSync(join(dir, 'second.txt'), 'utf8')).toBe('world');
  expect(readFileSync(join(dir, 'feature.txt'), 'utf8')).toBe('hello');
  expect(() => submit()).toThrow();
  await projects.decide(dir, second.id, second.head!, 'undo');
  expect(latest().phase).toBe('reverted');
  expect(existsSync(join(dir, 'feature.txt'))).toBe(false);
  expect(existsSync(join(dir, 'second.txt'))).toBe(false);
}, 40000);
it('blocks acceptance of broken files but allows a new round to correct them', async () => {
  handler = ({ cwd }) => {
    writeFileSync(join(cwd, 'data.json'), '{');
    return { sessionId: native };
  };
  submit();
  const bad = await finish();
  expect(bad, bad.message).toMatchObject({ phase: 'pending', verification: 'failed' });
  await expect(projects.decide(dir, bad.id, bad.head!, 'accept')).rejects.toThrow();
  handler = ({ cwd }) => {
    writeFileSync(join(cwd, 'data.json'), '{}');
    return { sessionId: native };
  };
  submit('fix');
  const fixed = await finish();
  expect(fixed, fixed.message).toMatchObject({ phase: 'pending', from: bad.head });
  expect(fixed.verification).not.toBe('failed');
  await projects.decide(dir, fixed.id, fixed.head!, 'accept');
  expect(readFileSync(join(dir, 'data.json'), 'utf8')).toBe('{}');
}, 40000);
it('rejects forged continuation, duplicate runs and unapproved calls', async () => {
  expect(() =>
    validateIpc('hub:workSessions', [
      dir,
      { type: 'run', text: 'test', projectKey, id, fingerprint, resumeId: native },
    ]),
  ).toThrow();
  expect(() => center.command(dir, { type: 'create', projectKey, member: 'claude', fingerprint })).toThrow();
  allow = false;
  submit();
  expect(() => submit()).toThrow();
  const round = await finish();
  expect(round).toMatchObject({ phase: 'stopped', calls: 0 });
  expect(list().sessions[0].draft).toBe('write');
  expect(codex.calls).toHaveLength(0);
});
it('keeps the draft and does not dispatch for mismatched sources or an exhausted daily limit', async () => {
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 1 });
  submit();
  const first = await finish();
  expect(first, first.message).toMatchObject({ phase: 'pending', calls: 1 });
  expect(list().remaining).toBe(0);
  expect(() => submit()).toThrow();
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 0 });
  writeFileSync(join(dir, 'README.md'), 'user changed');
  git(dir, 'commit', '-am', 'change original');
  submit('next');
  expect((await finish()).phase).toBe('failed');
  expect(list().sessions[0]).toMatchObject({ draft: 'next', candidateId: first.id });
  expect(codex.calls).toHaveLength(1);
}, 30000);
it('stops just the requested turn, ignores late results and preserves the previous candidate', async () => {
  submit();
  const first = await finish();
  handler = ({ cwd, signal }) =>
    new Promise((resolve) => {
      writeFileSync(join(cwd, 'feature.txt'), 'discard me');
      signal!.addEventListener('abort', () => resolve({ sessionId: native, text: 'late success' }), { once: true });
    });
  submit('edit');
  await vi.waitFor(() => expect(codex.calls).toHaveLength(2), { timeout: 10000 });
  const requestId = latest().id;
  center.command(dir, { type: 'stop', id, projectKey, requestId: first.id });
  expect(projects.hasWorkSession(dir)).toBe(true);
  center.command(dir, { type: 'draft', id, projectKey, text: 'keep' });
  center.command(dir, { type: 'stop', id, projectKey, requestId });
  expect((await finish()).phase).toBe('stopped');
  expect(list().sessions[0]).toMatchObject({ candidateId: first.id, draft: 'keep' });
  expect(readFileSync(join(reviewRecord(first.id).target, 'feature.txt'), 'utf8')).toBe('hello');
  expect(center.progress()).toEqual({});
  handler = ({ cwd }) => {
    if (readFileSync(join(cwd, 'feature.txt'), 'utf8') !== 'hello') throw Error('dirty base');
    writeFileSync(join(cwd, 'feature.txt'), 'safe');
    return { sessionId: native };
  };
  submit('retry from candidate');
  const retried = await finish();
  expect(retried, retried.message).toMatchObject({ phase: 'pending', from: first.head, continuity: 'history' });
  expect(codex.calls[2].opts.cwd).not.toBe(codex.calls[1].opts.cwd);
  expect(codex.calls[2].opts.resumeId).toBeUndefined();
}, 30000);
it('never retries a conflicting native receipt', async () => {
  submit();
  const first = await finish();
  handler = () => ({ sessionId: '0197ea63-4dc7-7b61-9480-f1370d996a81' });
  submit('more');
  expect(await finish()).toMatchObject({ phase: 'failed', continuity: 'unverified' });
  expect(list().sessions[0].candidateId).toBe(first.id);
  expect(codex.calls).toHaveLength(2);
}, 30000);
it('refuses to follow a replaced candidate directory', async () => {
  submit();
  const first = await finish();
  const target = reviewRecord(first.id).target;
  renameSync(target, target + '-old');
  await expect(projects.decide(dir, first.id, first.head!, 'accept')).rejects.toThrow();
  expect(existsSync(join(dir, 'feature.txt'))).toBe(false);
}, 20000);
it('retains a damaged work record and does not replay it on launch', async () => {
  const file = join(workspacePaths(dir).workSessions, id + '.json');
  writeFileSync(file, '{');
  await reopen();
  expect(list().warning).toBeTruthy();
  expect(list().sessions).toEqual([]);
  expect(readFileSync(file, 'utf8')).toBe('{');
  expect(codex.calls).toHaveLength(0);
});
it('waits for assistance and resumes the same CLI once after the answer', async () => {
  handler = ({ cwd }) => {
    if (codex.calls.length === 1)
      return {
        sessionId: native,
        text: 'AGENT_HUB_REQUEST {"kind":"choice","question":"显示范围？","options":["全部","活跃"]}',
      };
    writeFileSync(join(cwd, 'filter.txt'), 'active');
    return { sessionId: native, text: 'done' };
  };
  submit();
  await vi.waitFor(() => expect(projects.states[0].requests?.length).toBe(1), { timeout: 16000 });
  const { requests, conversationId } = projects.states[0];
  expect(latest().phase).toBe('waiting');
  expect(codex.calls).toHaveLength(1);
  expect(() => projects.assertFree(dir)).toThrow();
  await projects.respond(
    dir,
    conversationId,
    { id: requests![0].id, action: 'answer', selection: [1] },
    async () => 'worktree',
  );
  const end = await finish();
  expect(end, end.message).toMatchObject({ phase: 'pending', calls: 2, continuity: 'verified' });
  expect(codex.calls[1].opts.resumeId).toBe(native);
  expect(codex.calls[1].prompt).toContain('活跃');
}, 30000);
it('requires fresh approval when login expires before a native continuation', async () => {
  submit();
  const first = await finish();
  handler = ({ cwd }) => {
    if (codex.calls.length === 2) return { ok: false, errorKind: 'auth', error: 'login required' };
    writeFileSync(join(cwd, 'after.txt'), 'ok');
    return { sessionId: native };
  };
  submit('keep my new instruction');
  await vi.waitFor(() => expect(projects.states[0].requests?.[0]?.query.kind).toBe('login'), { timeout: 16000 });
  const { requests, conversationId } = projects.states[0];
  expect(codex.calls).toHaveLength(2);
  expect(latest().phase).toBe('waiting');
  await projects.respond(dir, conversationId, { id: requests![0].id, action: 'answer' }, async () => 'worktree');
  const end = await finish();
  expect(end, end.message).toMatchObject({ phase: 'pending', calls: 2, from: first.head, continuity: 'verified' });
  expect(codex.calls[2].opts.resumeId).toBe(native);
  expect(codex.calls[2].prompt).toContain('keep my new instruction');
  expect(approvals).toBe(3);
}, 45000);
it('cannot inherit the old member approval after permission changes', async () => {
  await projects.setPermissionMode(dir, 'ask');
  expect(list().members.find((m) => m.id === 'codex')!.fingerprint).not.toBe(fingerprint);
  expect(() => submit()).toThrow();
  expect(codex.calls).toHaveLength(0);
});
it('does not use the previous project binding when a directory is replaced at the same path', async () => {
  const moved = dir + '-old';
  renameSync(dir, moved);
  try {
    renameSync(makeRepo(), dir);
    await reopen();
    expect(list().projectKey).not.toBe(projectKey);
    expect(list().sessions).toHaveLength(0);
    expect(() => center.command(dir, { type: 'run', projectKey, fingerprint, id, text: 'stale' })).toThrow();
    expect(codex.calls).toHaveLength(0);
  } finally {
    rmSync(moved, { recursive: true, force: true, maxRetries: 3 });
  }
});
it('rejects a cloud worker after switching to local-only mode', async () => {
  saveUsageSettings(dir, { mode: 'local-only', dailyLimit: 1 });
  try {
    submit();
    await finish();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
  }
  expect(list().remaining).toBe(1);
  expect(codex.calls).toHaveLength(0);
});
it('will not dispatch a queued worker if its source changed while a consultation held the CLI', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = withConsultationSlot(
    projectKey,
    'codex',
    new AbortController().signal,
    () => {},
    () => gate,
  );
  try {
    submit();
    await vi.waitFor(() => expect(latest().activity).toContain('等待成员执行'), { timeout: 16000 });
    writeFileSync(join(dir, 'README.md'), 'local edits');
  } finally {
    release();
    await running;
  }
  expect(await finish()).toMatchObject({ phase: 'failed', calls: 0 });
  expect(codex.calls).toHaveLength(0);
}, 30000);
it('recovers the recorded version when delivery completed just before interruption, without redispatch', async () => {
  submit();
  const first = await finish();
  const file = join(workspacePaths(dir).workSessions, id + '.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const previous = data.session.rounds[0];
  delete previous.ended;
  delete previous.head;
  delete data.session.candidateId;
  previous.phase = 'checking';
  writeFileSync(file, JSON.stringify(data));
  await reopen();
  expect(latest()).toMatchObject({ phase: 'pending', head: first.head, canReview: true });
  expect(list().sessions[0].candidateId).toBe(first.id);
  expect(codex.calls).toHaveLength(1);
}, 30000);

it('starts an explicit summary fork on the pinned files without borrowing or replacing the old native thread', async () => {
  submit();
  const original = await finish();
  const command = {
    type: 'fork' as const, id, projectKey, fingerprint, candidateId: original.id, head: original.head!,
  };
  expect(() => center.command(dir, { ...command, head: '0'.repeat(40) })).toThrow();
  expect(() => center.command(dir, { ...command, fingerprint: '0'.repeat(64) })).toThrow();
  const notes='保留快捷键，沿用已经核对的接口。';
  expect(()=>center.command(dir,{...command,notes:'a'.repeat(2401)})).toThrow();
  const state = center.command(dir, {...command,notes});
  const next = state.sessions[0];
  expect(next.draft.endsWith(notes)).toBe(true);
  expect(state.sessions.find(item=>item.id===id)?.draft).not.toContain(notes);
  expect(next.forkedFrom?.sessionId).toBe(id);
  expect(next.draft).toContain('feature.txt');
  expect(JSON.stringify(state)).not.toContain(native);
  expect(codex.calls).toHaveLength(1);
  await reopen();
  const firstCwd = codex.calls[0].opts.cwd;
  handler = ({ cwd, resumeId }) => {
    expect(cwd).not.toBe(firstCwd);
    expect(resumeId).toBeUndefined();
    expect(readFileSync(join(cwd, 'feature.txt'), 'utf8')).toBe('hello');
    writeFileSync(join(cwd, 'fork.txt'), 'new');
    return { text: 'done', sessionId: '0197ea63-4dc7-7b61-9480-f1370d996a81' };
  };
  center.command(dir, { type: 'run', id: next.id, projectKey, fingerprint, text: 'use these files' });
  const branched = await finish();
  expect(branched, branched.message).toMatchObject({ phase: 'pending', from: original.head });
  expect(list().sessions.find(s => s.id === id)?.candidateId).toBe(original.id);
  expect(existsSync(join(firstCwd, 'fork.txt'))).toBe(false);
});

it('rejects a stale fork draft after the original candidate is discarded', async () => {
  submit();
  const original = await finish();
  const next = center.command(dir, { type: 'fork', id, projectKey, fingerprint,
    candidateId: original.id, head: original.head! }).sessions[0];
  await projects.decide(dir, original.id, original.head!, 'discard');
  expect(() => center.command(dir, { type: 'run', id: next.id, projectKey, fingerprint, text: 'no' })).toThrow();
  expect(codex.calls).toHaveLength(1);
});

it('checks the exact pending candidate locally without rewriting the delivery or using a model call', async () => {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({scripts:{test:'node -e "process.exit(0)"'}}));
  git(dir, 'add', 'package.json');
  git(dir, 'commit', '-m', 'local test');
  submit();
  const current = await finish();
  const command = {type:'recheck', projectKey, id, candidateId:current.id, head:current.head!} as const;
  expect(current.phase, current.message).toBe('pending');
  await expect(center.request(dir, {...command,head:'f'.repeat(40)})).rejects.toThrow();
  expect(()=>validateIpc('hub:workSessions',[dir,{...command,argv:['custom']}])).toThrow();
  const stages: string[] = [];
  center.onChange = () => {
    const current = list().rechecking;
    if (current) stages.push(current.stage);
  };
  await center.request(dir, command);
  expect(stages).toContain('验收 · npm run test');
  expect(list().rechecking).toBeUndefined();
  const checked = latest();
  expect(checked.recheck?.checks).toContainEqual(expect.objectContaining({name:'npm run test',state:'passed'}));
  expect(checked.recheck?.head).toBe(current.head);
  expect(checked.checks).toEqual(current.checks);
  expect(projects.hasWorkSession(dir)).toBe(false);
  await reopen();
  expect(latest().recheck).toEqual(checked.recheck);
  writeFileSync(join(dir,'unexpected.txt'), 'edited');
  await expect(center.request(dir,command)).rejects.toThrow();
  expect(codex.calls).toHaveLength(1);
  expect(projects.hasWorkSession(dir)).toBe(false);
}, 45000);

it('keeps a failed report immutable and submits a new review only after a complete exact local retry', async () => {
  const flag = join(home, 'service-ready');
  writeFileSync(join(dir, 'test.cjs'), "process.exit(require('node:fs').existsSync("+JSON.stringify(flag)+") ? 0 : 1)");
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {test: 'node test.cjs'} }));
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'local check');
  submit();
  const failed = await finish();
  expect(failed.verification, JSON.stringify(failed.checks)).toBe('failed');
  expect(failed.checkPlan).toHaveLength(64);
  const cmd = { type:'revalidate', projectKey, id, candidateId: failed.id, head: failed.head! } as const;
  const pin = { ...cmd, type: 'pinReview' } as const;
  await center.request(dir, pin);
  const original = reviewRecord(failed.id).d;
  expect(() => validateIpc('hub:workSessions', [dir, {...cmd, checkPlan: failed.checkPlan}])).toThrow();
  await expect(center.request(dir, {...cmd, head:'c'.repeat(40)})).rejects.toThrow();
  await center.request(dir, cmd);
  expect(latest().id).toBe(failed.id);
  expect(latest().recheck?.checks.some(c=>c.state==='failed')).toBe(true);
  writeFileSync(flag, 'ready');
  await reopen();
  const configPath = join(home, 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  writeFileSync(configPath, JSON.stringify({ ...config, verification: { timeoutSeconds: 241 } }));
  await expect(center.request(dir, cmd)).rejects.toThrow(/检查/);
  writeFileSync(configPath, JSON.stringify(config));
  await center.request(dir, { ...cmd, type: 'recheck' });
  expect(latest().id).toBe(failed.id);
  expect(latest().recheck?.checks.every(c=>c.state==='passed')).toBe(true);
  await expect(projects.decide(dir, failed.id, failed.head!, 'accept')).rejects.toThrow();
  await center.request(dir, cmd);
  const fresh = latest();
  expect(fresh).toMatchObject({ revalidatedFrom:failed.id, phase:'pending', verification:'passed',
    head:failed.head, calls:0, files:['feature.txt'] });
  expect(fresh.id).not.toEqual(failed.id);
  expect(existsSync(join(dir,'feature.txt'))).toBe(false);
  expect(reviewRecord(failed.id).d).toEqual(original);
  await reopen();
  expect(latest().id).toBe(fresh.id);
  await expect(center.request(dir, cmd)).rejects.toThrow();
  await expect(center.request(dir, pin)).rejects.toThrow();
  await projects.decide(dir, fresh.id, fresh.head!, 'accept');
  expect(readFileSync(join(dir,'feature.txt'),'utf8')).toBe('hello');
  await projects.decide(dir, fresh.id, fresh.head!, 'undo');
  expect(existsSync(join(dir,'feature.txt'))).toBe(false);
  expect(codex.calls).toHaveLength(1);
}, 60000);

it('does not renew a failed approval when a command is skipped or a review target changed', async () => {
  writeFileSync(join(dir,'package.json'), JSON.stringify({scripts:{test:'node -e "process.exit(1)"'}}));
  git(dir,'add','package.json');
  git(dir,'commit','-m','failing check');
  submit();
  const first = await finish();
  expect(first.verification).toBe('failed');
  const cmd = {type:'revalidate', projectKey, id, candidateId:first.id, head:first.head!} as const;
  const original = projects.repairContext.bind(projects);
  vi.spyOn(projects, 'repairContext').mockImplementation((...args) => ({
    ...original(...args), approve: async () => false,
  }));
  await center.request(dir, cmd);
  expect(latest().id).toEqual(first.id);
  expect(latest().recheck?.checks.at(-1)?.state).toBe('skipped');
  expect(latest().verification).toBe('failed');
  await expect(projects.decide(dir,first.id,first.head!,'accept')).rejects.toThrow();
  writeFileSync(join(reviewRecord(first.id).target, 'feature.txt'), 'newer than the report');
  await expect(center.request(dir, {...cmd,type:'pinReview'})).rejects.toThrow();
  await expect(center.request(dir,cmd)).rejects.toThrow();
  expect(codex.calls).toHaveLength(1);
  expect(projects.hasWorkSession(dir)).toBe(false);
}, 45000);
