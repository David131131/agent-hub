import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { decideProjectConfig, localTeam, projectConfig, saveTeam } from '../src/core/config.js';
import { notePath, readNote, saveNote } from '../src/core/context.js';
import { saveUsageSettings, usageFolder, usageReport, usageSettings } from '../src/core/usageStore.js';
import { memoryFile, readMemory, updateMemory } from '../src/core/memoryStore.js';
import { canonicalPath } from '../src/core/windowsPaths.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace, pendingProjectData, prepareWorkspaceTrash, workspacePaths } from '../desktop/electron/workspaces.js';
import { MockAdapter, tempDir } from './helpers.js';

let home: string, dir: string;
beforeEach(() => {
  home = tempDir();
  dir = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => vi.unstubAllEnvs());

function client(claude = new MockAdapter('claude', () => ({ sessionId: 'OLD_SESSION', text: 'ok' }))) {
  return new ProjectSessions(() => {}, (d) => Hub.open(d, { adapters: { claude } }));
}
const preferences = { mode: 'local-only' as const, dailyLimit: 88 };

async function original() {
  const sessions = client();
  const session = await sessions.open(dir);
  saveNote(dir, 'OLD_PRIVATE_NOTE');
  updateMemory(dir, {
    revision: 0,
    action: { type: 'save', value: { category: 'fact', enabled: true, text: 'OLD_MEMORY', pinned: true } },
  });
  await sessions.chat(dir, 'OLD_MESSAGE');
  saveTeam(dir, { lead: 'codex', reviewer: 'codex', enabledAgents: ['codex', 'ollama'] });
  saveUsageSettings(dir, preferences);
  return { sessions, session };
}

it('keeps the same folder on reimport and keeps all records apart when another folder takes its place', async () => {
  const { sessions } = await original();
  const oldPath = workspacePaths(dir).current;
  const originalNote = notePath(dir);
  await sessions.remove(dir, async () => {});
  expect(loadWorkspace(dir)?.lead?.sessionId).toBe('OLD_SESSION');
  expect(localTeam(dir)?.lead).toBe('codex');
  expect(readNote(dir)).toBe('OLD_PRIVATE_NOTE');
  expect(usageSettings(dir)).toEqual(preferences);
  expect((await usageReport(dir)).today).toBe(1);

  const previous = join(tempDir(), 'renamed');
  renameSync(dir, previous);
  mkdirSync(dir);
  expect.soft(loadWorkspace(dir)).toBeNull();
  expect.soft(readNote(dir)).toBe('');
  expect.soft(readMemory(dir).items).toEqual([]);
  expect.soft(localTeam(dir)).toBeUndefined();
  expect.soft(usageSettings(dir)).toEqual({ mode: 'balanced', dailyLimit: 0 });
  expect.soft((await usageReport(dir)).today).toBe(0);

  const claude = new MockAdapter('claude', () => ({ text: 'ok' }));
  const fresh = client(claude);
  const { workspace } = await fresh.open(dir);
  expect(workspace.state.messages).toEqual([]);
  await fresh.chat(dir, 'new request');
  expect(claude.calls).toHaveLength(1);
  expect(JSON.stringify(claude.calls)).not.toContain('OLD_');
  expect(claude.calls[0].opts.resumeId).toBeUndefined();
  expect(readFileSync(originalNote, 'utf8')).toBe('OLD_PRIVATE_NOTE');
  expect(readFileSync(oldPath, 'utf8')).toContain('OLD_MESSAGE');
  renameSync(dir, join(tempDir(), 'new'));
  renameSync(previous, dir);
  expect(loadWorkspace(dir)?.lead?.sessionId).toBe('OLD_SESSION');
});

it('sends no stale system prompt or native session on a cold restart', async () => {
  const sessions = client();
  await sessions.open(dir);
  saveNote(dir, 'OLD_PRIVATE_NOTE');
  await sessions.chat(dir, 'OLD_MESSAGE');
  renameSync(dir, join(tempDir(), 'previous'));
  mkdirSync(dir);
  const claude = new MockAdapter('claude', () => ({ text: 'ok' }));
  const restarted = client(claude);
  await restarted.open(dir);
  await restarted.chat(dir, 'new request');
  expect.soft(claude.calls[0].opts.systemPrompt).not.toContain('OLD_PRIVATE_NOTE');
  expect(claude.calls[0].opts.resumeId).toBeUndefined();
});

it('binds authorization for project commands to the folder as well as the configuration text', () => {
  const config = JSON.stringify({ verification: { commands: [['test']] } });
  const path = join(dir, '.agent-hub.json');
  writeFileSync(path, config);
  const fingerprint = projectConfig(dir).trust!.fingerprint;
  decideProjectConfig(dir, fingerprint, true);
  expect(projectConfig(dir).trust?.status).toBe('trusted');
  renameSync(dir, join(tempDir(), 'old'));
  mkdirSync(dir);
  writeFileSync(path, config);
  expect(projectConfig(dir).trust?.status).toBe('pending');
  expect(() => decideProjectConfig(dir, fingerprint, true)).toThrow('改变');
});

it('isolates a recreated empty directory even after deletion', () => {
  saveNote(dir, 'OLD_NOTE');
  rmdirSync(dir);
  mkdirSync(dir);
  expect(readNote(dir)).toBe('');
});

it('rejects stale sessions and does not leak notes, history or native ids into a new request', async () => {
  const claude = new MockAdapter('claude', () => ({ sessionId: 'OLD_SESSION', text: 'ok' }));
  const sessions = client(claude);
  const first = await sessions.open(dir);
  saveNote(dir, 'OLD_PRIVATE_NOTE');
  await sessions.chat(dir, 'OLD_MESSAGE');
  renameSync(dir, join(tempDir(), 'old'));
  mkdirSync(dir);
  expect(() => sessions.chat(dir, 'late')).toThrow('重新打开');
  const second = await sessions.open(dir);
  expect(second.workspace.state.revision).toBeGreaterThan(first.workspace.state.revision);
  expect(second.workspace.state.conversationId).not.toBe(first.workspace.state.conversationId);
  await sessions.chat(dir, 'fresh');
  expect(JSON.stringify(claude.calls.at(-1))).not.toContain('OLD_');
  expect(claude.calls.at(-1)?.opts.resumeId).toBeUndefined();
});

it('resolves the original workspace before moving its folder to trash', async () => {
  await original();
  const prepared = prepareWorkspaceTrash(dir)!;
  const originalFile = workspacePaths(dir).current;
  const bin = tempDir();
  renameSync(dir, join(bin, 'project'));
  mkdirSync(dir);
  const fresh = client();
  await fresh.open(dir);
  await fresh.chat(dir, 'new request');
  await prepared(async (path) => renameSync(path, join(bin, basename(path))));
  expect(existsSync(originalFile)).toBe(false);
  expect(readFileSync(join(bin, basename(originalFile)), 'utf8')).toContain('OLD_MESSAGE');
  expect(loadWorkspace(dir)?.messages[0].content).toBe('new request');
});

it.each(['import', 'fresh'] as const)('never reads a path-only note until the user decides to %s', (choice) => {
  const legacy = join(home, 'notes', createHash('sha256').update(dir).digest('hex') + '.txt');
  mkdirSync(join(home, 'notes'));
  writeFileSync(legacy, 'OLD_PRIVATE_NOTE');
  expect(readNote(dir)).toBe('');
  const pending = pendingProjectData(dir)!;
  expect(pending.kinds.length).toBeGreaterThan(0);
  pending.decide(choice);
  expect(pendingProjectData(dir)).toBeUndefined();
  expect(readNote(dir)).toBe(choice === 'import' ? 'OLD_PRIVATE_NOTE' : '');
  expect(readFileSync(legacy, 'utf8')).toBe('OLD_PRIVATE_NOTE');
  renameSync(dir, join(tempDir(), 'previous'));
  mkdirSync(dir);
  expect(readNote(dir)).toBe('');
});

it('keeps old workspaces, memory and budget intact through an explicit upgrade', async () => {
  await original();
  const root = canonicalPath(dir);
  const canonical = process.platform === 'win32' ? root.toLowerCase() : root;
  const hash = (p: string) => createHash('sha256').update(p).digest('hex');
  const key = basename(memoryFile(dir), '.json');
  renameSync(notePath(dir), join(home, 'notes', hash(dir) + '.txt'));
  renameSync(join(home, 'teams', key + '.json'), join(home, 'teams', hash(dir) + '.json'));
  renameSync(usageFolder(dir), join(home, 'usage', hash(canonical)));
  const oldBook = hash(canonical + '\0' + statSync(dir, { bigint: true }).ino);
  renameSync(memoryFile(dir), join(home, 'memory', oldBook + '.json'));
  const oldChat = createHash('sha1').update(dir).digest('hex').slice(0, 16);
  const from = join(home, 'workspaces', oldChat + '.json');
  renameSync(workspacePaths(dir).current, from);
  expect(loadWorkspace(dir)).toBeNull();
  expect(localTeam(dir)).toBeUndefined();
  expect(readMemory(dir).items).toEqual([]);
  expect((await usageReport(dir)).today).toBe(0);
  const transfer = pendingProjectData(dir)!;
  expect(transfer.kinds).toHaveLength(5);
  transfer.decide('import');
  expect(readFileSync(from, 'utf8')).toContain('OLD_MESSAGE');
  expect(loadWorkspace(dir)?.lead?.sessionId).toBe('OLD_SESSION');
  expect(readMemory(dir).items[0].text).toBe('OLD_MEMORY');
  expect(localTeam(dir)?.lead).toBe('codex');
  expect(usageSettings(dir)).toEqual(preferences);
  expect((await usageReport(dir)).today).toBe(1);
});

it('rejects a legacy transfer if its source predates the project or its target was replaced', () => {
  const path = join(home, 'notes', createHash('sha256').update(dir).digest('hex') + '.txt');
  mkdirSync(join(home, 'notes'));
  writeFileSync(path, 'OLD_NOTE');
  const pending = pendingProjectData(dir)!;
  utimesSync(path, 1, 1);
  expect(pendingProjectData(dir)).toBeUndefined();
  renameSync(dir, join(tempDir(), 'previous'));
  mkdirSync(dir);
  expect(() => pending.decide('import')).toThrow('目录已改变');
  expect(readNote(dir)).toBe('');
});
