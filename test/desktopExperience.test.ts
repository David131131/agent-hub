import { beforeEach, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync, unlinkSync, symlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, executePlan, normalizePlan } from '../src/core/index.js';
import { decideReview, deliveryRecord } from '../src/core/review.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { previewFile } from '../desktop/electron/preview.js';
import { emptyWorkspace, hasNewReply } from '../desktop/src/shared/workspace.js';
import { taskNotice } from '../desktop/src/shared/notifications.js';
import { verifiedTarget, needsSetup, setupAgent, setupStep } from '../desktop/src/shared/setup.js';
import { previewRank } from '../desktop/src/shared/previews.js';
import type { AgentSnapshot, WorkspaceUpdate } from '../desktop/src/shared/types.js';

beforeEach(() => {
  process.env.AGENT_HUB_HOME = tempDir();
});
const plan = normalizePlan({
  tasks: [{ id: 'write', type: 'backend', title: 'write', instructions: 'edit files' }],
}).plan!;
async function direct(cwd: string, change: () => void, fail = false) {
  const mock = new MockAdapter('codex', () => {
    change();
    return { text: 'done', ok: !fail, error: fail ? 'failed' : undefined };
  });
  const result = await executePlan(plan, {
    cwd,
    manualReview: true,
    isolation: 'in-place',
    config: ConfigSchema.parse({ verification: { maxRepairRounds: 0 } }),
    adapters: { codex: mock, claude: mock, gemini: mock },
    available: new Set(['codex']),
  });
  const id = result.runId;
  const { d } = deliveryRecord(id);
  const file = join(result.logDir, 'undo.json');
  return { d, id, file, undo: () => decideReview(cwd, id, d.undoKey!, 'undo') };
}

it('undo restores pre-existing changes and deletions without changing the Git index or unrelated files', async () => {
  const dir = makeRepo(),
    readme = join(dir, 'README.md'),
    del = join(dir, '删掉.txt'),
    added = join(dir, 'index.html'),
    other = join(dir, 'other.txt');
  writeFileSync(readme, 'staged');
  git(dir, 'add', 'README.md');
  writeFileSync(readme, 'mine');
  writeFileSync(del, Buffer.from([1, 0, 2]));
  writeFileSync(other, 'PRIVATE-CONTENT');
  const { d, id, file, undo } = await direct(dir, () => {
    writeFileSync(readme, 'agent');
    unlinkSync(del);
    writeFileSync(added, 'hello');
  });
  expect(d.undoKey, d.error ?? d.cleanupWarning).toMatch(/^[a-f0-9]{64}$/);
  expect(statSync(file).mode & 0o777).toEqual(0o600);
  expect(readFileSync(file, 'utf8')).not.toContain(Buffer.from('PRIVATE-CONTENT').toString('base64'));
  expect((await previewFile(id, 'index.html')).body).toBe('hello');
  writeFileSync(other, 'new');
  expect((await undo()).delivery?.outcome).toBe('reverted');
  expect(readFileSync(readme, 'utf8')).toBe('mine');
  expect(readFileSync(other, 'utf8')).toBe('new');
  expect(git(dir, 'show', ':README.md')).toBe('staged');
  expect(readFileSync(del)).toEqual(Buffer.from([1, 0, 2]));
  expect(existsSync(added)).toBe(false);
  expect(existsSync(file)).toBe(false);
  await expect(undo()).rejects.toThrow();
  await expect(previewFile(id, 'index.html')).rejects.toThrow();
}, 20000);
it('refuses a later edit before touching any file, also outside Git', async () => {
  const dir = tempDir(),
    a = join(dir, 'a.txt'),
    b = join(dir, 'b.txt');
  writeFileSync(a, 'before');
  const { undo, d } = await direct(dir, () => {
    writeFileSync(a, 'after');
    writeFileSync(b, 'after');
  });
  expect(d.undoKey).toBeTruthy();
  writeFileSync(b, 'user');
  await expect(undo()).rejects.toThrow('变化');
  expect(readFileSync(a, 'utf8')).toBe('after');
  expect(readFileSync(b, 'utf8')).toBe('user');
});
it('allows undo of a failed in-place worker that left files behind', async () => {
  const dir = tempDir(),
    a = join(dir, 'failed.txt');
  const { undo, d } = await direct(dir, () => writeFileSync(a, 'partial'), true);
  expect(d.outcome).toBe('failed');
  await undo();
  expect(existsSync(a)).toBe(false);
});
it('rejects an index change or a tampered restore point', async () => {
  const dir = makeRepo(),
    a = join(dir, 'README.md');
  const { undo, file } = await direct(dir, () => writeFileSync(a, 'new'));
  git(dir, 'add', 'README.md');
  await expect(undo()).rejects.toThrow();
  git(dir, 'restore', '--staged', 'README.md');
  writeFileSync(file, '{}');
  await expect(undo()).rejects.toThrow();
  expect(readFileSync(a, 'utf8')).toBe('new');
});
it('does not back up a sensitive file or mistake a replaced symlink for a new file', async () => {
  for (const name of ['.env', 'link.txt']) {
    const dir = tempDir(),
      file = join(dir, name);
    if (name === 'link.txt') symlinkSync('missing', file);
    else writeFileSync(file, 'secret');
    const res = await direct(dir, () => {
      unlinkSync(file);
      writeFileSync(file, 'agent');
      writeFileSync(join(dir, 'ok.txt'), 'ok');
    });
    expect(res.d.undoKey).toBeUndefined();
    expect(existsSync(res.file)).toBe(false);
  }
});
it('updates project order only when a new response finishes, never on a review decision or cancellation', () => {
  const state = emptyWorkspace('/tmp/example');
  state.notice = '新回复';
  state.messages.push({id:'answer', role:'lead', content:'ok', timestamp:new Date().toISOString()});
  const update: WorkspaceUpdate = { state, completedActivity:'thinking', reason:'finished' };
  expect(hasNewReply(update)).toBe(true);
  expect(hasNewReply({...update, reason:'change'})).toBe(false);
  expect(hasNewReply({...update, completedActivity:undefined})).toBe(false);
  expect(hasNewReply({...update, completedActivity:'running'})).toBe(false);
  for (const notice of ['已取消','失败'] as const) {
    expect(hasNewReply({...update, state:{...state,notice}})).toBe(false);
  }
  state.runId='same';
  state.notice = '已完成';
  state.messages.push({id:'summary',role:'review',runId:'same',content:'ok',timestamp:new Date().toISOString()});
  expect(hasNewReply({...update, completedActivity:'reviewing'})).toBe(true);
  expect(hasNewReply({...update, completedActivity:'running', state:{...state, notice:undefined}})).toBe(false);
  state.runId='different';
  expect(hasNewReply({...update, completedActivity:'running'})).toBe(false);
});
it('routes only new terminal job notices to the matching project and tab', () => {
  const state = emptyWorkspace('/tmp/example');
  const update: WorkspaceUpdate = { state, completedActivity: 'thinking', reason: 'finished' };
  state.notice = '待确认';
  expect(taskNotice(update)?.target).toEqual({ path: state.path, conversationId: state.conversationId, tab: 'chat' });
  state.notice = '失败';
  expect(taskNotice(update)?.target.tab).toBe('chat');
  update.completedActivity = 'reviewing';
  for (const notice of ['已完成', '待审阅', '失败', '部分完成', '需检查'] as const) {
    state.notice = notice;
    expect(taskNotice(update)?.target.tab).toBe('board');
  }
  expect(taskNotice({ ...update, reason: 'change' })).toBeUndefined();
  expect(taskNotice({ ...update, completedActivity: undefined })).toBeUndefined();
  state.notice = '已取消';
  expect(taskNotice(update)).toBeUndefined();
});
it('requires a real test on first use and keeps upgraded projects accessible', () => {
  expect(needsSetup(null, false)).toBe(true);
  expect(needsSetup(null, true)).toBe(false);
  expect(needsSetup('pending', true)).toBe(true);
  expect(needsSetup('done', false)).toBe(false);
  const agent: AgentSnapshot = {
    id: 'codex',
    name: 'Codex',
    strengths: '',
    installCommand: '',
    loginHint: '',
    loginCommandText: '',
    installed: false,
    auth: 'unknown',
  };
  expect(setupStep(agent, true, true)).toBe(0);
  agent.installed = true;
  expect(setupStep(agent, false, false)).toBe(1);
  expect(setupStep(agent, true, false)).toBe(2);
  agent.auth = 'missing';
  expect(setupStep(agent, true, true)).toBe(1);
  agent.auth = 'ok';
  expect(setupStep(agent, false, false)).toBe(2);
  expect(setupStep(agent, false, true)).toBe(3);
  const tested = { ...agent, pingPassed: true, pingTarget: agent.id, pingModel: 'a' };
  expect(verifiedTarget(agent, 'codex')).toBe(false);
  expect(verifiedTarget(tested, 'codex', 'a')).toBe(true);
  expect(verifiedTarget(tested, 'codex', 'b')).toBe(false);
  expect(verifiedTarget({ ...tested, pingPassed: false }, 'codex')).toBe(false);
  expect(verifiedTarget({ ...tested, pingTarget: 'claude' }, 'codex')).toBe(false);
  expect(setupAgent(['claude', 'codex'], [agent], 'claude')).toBe('codex');
  expect(setupAgent(['claude'], [agent], 'codex')).toBe('claude');
});
it('constrains new IPC endpoints and prioritizes presentable deliverables', () => {
  const run = '20261219-091133-abcd';
  validateIpc('hub:testAgent', ['codex', undefined]);
  validateIpc('hub:editResult', [run, 'index.html']);
  validateIpc('hub:resultFolder', [run]);
  expect(() => validateIpc('hub:testAgent', ['bad', undefined])).toThrow();
  expect(() => validateIpc('hub:editResult', [run, 'file', 'app'])).toThrow();
  expect(() => validateIpc('hub:resultFolder', ['../'])).toThrow();
  expect(() => validateIpc('hub:takeNotification', ['fake'])).toThrow();
  expect(['app.js', 'logo.png', 'index.html'].sort((a, b) => previewRank(a) - previewRank(b))).toEqual([
    'index.html',
    'logo.png',
    'app.js',
  ]);
});
