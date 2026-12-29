import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DesktopStore } from '../desktop/electron/desktopStore.js';
import { createCommunity } from '../desktop/electron/community/index.js';
import { EditorIndex } from '../desktop/electron/editor/background.js';
import { nameCache, writeNames } from '../desktop/electron/editor/cache.js';
import { EditorContinuity } from '../desktop/electron/editor/continuity.js';
import { WorkBook, type StoredWork } from '../desktop/electron/workSessions/store.js';
import { loadWorkspace, saveWorkspace, workspacePaths } from '../desktop/electron/workspaces.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { canonicalPath } from '../src/core/windowsPaths.js';
import * as native from '../src/core/workSessions/native/index.js';
import { MockAdapter, tempDir } from './helpers.js';

let root: string, data: string, userData: string, project: string, key: string;
const id = '20261219-234953-abcd';
const sha = 'a'.repeat(40);
const thread = '0197ea63-4dc7-7b61-9480-f1370d996a80';
const fingerprint = 'e'.repeat(64);
const encode = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
const info = () => ({
  version: '1.0.0-beta.2', platform: 'win32' as const, arch: 'x64' as const, channel: 'stable' as const,
  language: 'en' as const, diagnostics: [],
});
beforeEach(() => {
  root = canonicalPath(tempDir('beta2-compat-'));
  project = join(root, 'project 中文');
  data = join(root, 'Hub data');
  userData = join(root, 'desktop user');
  for (const dir of [project, data, userData]) mkdirSync(dir, { mode: 0o700 });
  vi.stubEnv('AGENT_HUB_HOME', data);
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('offline fixture'); }));
  key = projectKey(project);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function startedWork(interrupted: boolean): StoredWork {
  return {
    projectKey: key,
    session: {
      id: randomUUID(), title: 'Synthetic session', draft: 'work draft', updated: 3,
      member: { id: 'codex', label: 'local fixture', engine: 'native', fingerprint, resume: 'native' },
      candidateId: interrupted ? undefined : id,
      rounds: [{
        id, taskId: 'work', prompt: 'private task', phase: interrupted ? 'running' : 'pending',
        message: '', started: 1, ended: interrupted ? undefined : 2, head: interrupted ? undefined : sha,
        activity: [], files: [], checks: [],
        guidance: [{ id: randomUUID(), at: 1, text: 'private input', status: interrupted ? 'sending' : 'received' }],
      }],
    },
    checkout: { runId: id, key, head: sha, mode: 'ask', nativeId: thread, codexUsage: { tokens: 91 } },
  };
}

it('opens existing desktop data, cleans only the index, and reopens without losing drafts, review or approvals', async () => {
  const conversationId = randomUUID();
  const source = { dir: project, projectKey: key };
  const paths = workspacePaths(project);
  const file = join(project, 'main.ts');
  writeFileSync(file, 'original');
  saveWorkspace(project, {
    conversationId, askBeforeRun: true, meetingEnabled: false, runMode: null, runId: null, runWarnings: [], liveTasks: [],
    messages: [{ id: 'message', role: 'user', content: 'private chat', timestamp: '2026-12-19T00:00:00Z' }],
  });
  const media = join(paths.media, conversationId);
  mkdirSync(media, { recursive: true });
  const asset = join(media, randomUUID() + '.txt');
  writeFileSync(asset, 'attached fixture');
  const candidate = join(data, 'worktrees', 'fixture', id, 'work');
  mkdirSync(candidate, { recursive: true });
  const edited = join(candidate, 'main.ts');
  writeFileSync(edited, 'unpublished change');
  const prior = startedWork(false);
  new WorkBook(project, key).save(prior);
  const sessionFile = join(paths.workSessions, prior.session.id + '.json');
  const originalBytes = [file, paths.current, asset, edited, sessionFile].map((path) => [path, readFileSync(path)] as const);

  const oldIndex = new EditorIndex(userData);
  const previous = new EditorContinuity(userData, oldIndex, () => project);
  await previous.handle({ type: 'update', value: { mode: 'economy', recovery: true } });
  const draft = { id: randomUUID(), path: 'main.ts', revision: fingerprint, text: 'not saved' };
  expect(previous.recovery({ type: 'put', source, ...draft })).toEqual({ ok: true });
  previous.detach();
  oldIndex.dispose();
  encode(join(userData, 'desktop-settings.json'), { language: 'zh-CN', claudeQuotaConsent: false });
  encode(join(userData, 'desktop-health.json'), {
    open: true, active: 1, phase: 'running',
    events: [{ issue: 'utility', at: 1, active: 1, error: 'private chat', path: project }],
  });
  writeNames(nameCache(userData, key), new Map([['', { stamp: fingerprint, count: 1, dirs: [], files: ['main.ts'] }]]));

  const store = new DesktopStore(userData);
  expect(store.problem?.issue).toBe('unexpected');
  const app = createCommunity({
    userData, index: new EditorIndex(userData), busy: () => false,
    info: () => ({ ...info(), diagnostics: store.diagnostics, language: store.language }),
  });
  const preview = await app.storage();
  const diagnostics = app.diagnostics();
  expect(diagnostics.diagnostics.map((d) => d.issue)).toEqual(['utility', 'unexpected']);
  const summary = JSON.stringify({ preview, diagnostics });
  for (const value of [project, key, 'private', 'not saved', 'work draft', thread, conversationId])
    expect(summary).not.toContain(value);
  const token = preview.groups.find((g) => g.group === 'index')!.token!;
  expect((await app.clean(token, async () => true)).result?.removed).toBe(1);
  store.close();

  const restarted = new DesktopStore(userData);
  expect(restarted.language).toBe('zh-CN');
  expect(restarted.claude).toBe(false);
  expect(restarted.problem).toBeUndefined();
  restarted.close();
  const editor = new EditorContinuity(userData, new EditorIndex(userData), () => project);
  expect(editor.settings).toEqual({ mode: 'economy', recovery: true });
  expect(editor.recovery({ type: 'read', source, id: draft.id })).toMatchObject({ ok: true, draft });
  expect(loadWorkspace(project)).toMatchObject({ conversationId, askBeforeRun: true, messages: [{ content: 'private chat' }] });
  expect(new WorkBook(project, key).entries.get(prior.session.id)).toEqual(prior);
  for (const [path, bytes] of originalBytes) expect(readFileSync(path)).toEqual(bytes);
  expect(fetch).not.toHaveBeenCalled();
});

it('restores interrupted work with unknown delivery, without replaying it or adopting an unverified checkout', async () => {
  const row = startedWork(true);
  new WorkBook(project, key).save(row);
  const path = join(workspacePaths(project).workSessions, row.session.id + '.json');
  const old = readFileSync(path);
  const worker = vi.spyOn(native, 'runNativeTurn');
  const app = createCommunity({ userData, index: new EditorIndex(userData), busy: () => false, info });
  expect((await app.storage()).groups).toEqual([]);
  const restored = new WorkBook(project, key).entries.get(row.session.id)!;
  expect(restored.session.rounds[0]).toMatchObject({ phase: 'interrupted', guidance: [{ status: 'unknown' }] });
  expect(restored.session.draft).toBe('work draft');
  expect(restored.checkout).toBeUndefined();
  expect(readFileSync(path)).toEqual(old);
  expect(worker).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['codex', 'claude', 'gemini', 'dsh'] as const)('keeps the authorized %s native turn and does not reissue on inspection', async (member) => {
  const resumeId = member === 'dsh' ? 'session-fixture' : thread;
  const adapter = new MockAdapter(member, () => ({ sessionId: resumeId, text: 'fixture' }));
  const controller = new AbortController();
  const app = createCommunity({ userData, index: new EditorIndex(userData), busy: () => false, info });
  const options = {
    cwd: project, mode: 'worker' as const, workerAccess: 'auto' as const,
    signal: controller.signal, resumeId, usageTag: { kind: 'task' as const, taskId: 'work' },
  };
  const turn = { member, adapter, options, requestId: randomUUID(), prompt: 'fixture' };
  expect(native.nativeCapabilities(member).resume).toBe('native');
  expect((await app.storage()).groups).toEqual([]);
  expect((await native.runNativeTurn(turn))).toMatchObject({ ok: true, continuity: 'verified', sessionId: resumeId });
  expect(adapter.calls[0].opts).toMatchObject(options);
  expect(adapter.calls[0].opts.signal).toBe(controller.signal);
  expect(JSON.stringify(app.diagnostics())).not.toContain(resumeId);
  expect((await native.runNativeTurn({ ...turn, options: { ...options, workerAccess: undefined } })).dispatched).toBe(false);
  controller.abort();
  await expect(native.runNativeTurn(turn)).rejects.toMatchObject({ name: 'AbortError' });
  expect(adapter.calls).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps Kimi in its supported role and never retries a conflicting native receipt', async () => {
  const kimi = new MockAdapter('kimi', () => ({}));
  const options = { cwd: project, mode: 'worker' as const, workerAccess: 'auto' as const };
  expect((await native.runNativeTurn({ member: 'kimi', adapter: kimi, requestId: 'k', prompt: 'k', options })).dispatched).toBe(false);
  expect(kimi.calls).toHaveLength(0);
  const codex = new MockAdapter('codex', () => ({ sessionId: randomUUID(), text: 'different thread' }));
  const result = await native.runNativeTurn({ member: 'codex', adapter: codex, requestId: 'c', prompt: 'fixture', options: { ...options, resumeId: thread } });
  expect(result).toMatchObject({ ok: false, continuity: 'unverified' });
  expect(codex.calls).toHaveLength(1);
  expect(existsSync(join(userData, 'workspace-index'))).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
