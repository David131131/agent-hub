import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import {
  CorruptWorkspaceError, loadWorkspace, saveWorkspace, workspacePaths,
} from '../desktop/electron/workspaces.js';
import { MockAdapter, tempDir } from './helpers.js';

const client = () => new ProjectSessions(() => {}, (d) => Hub.open(d, {
  adapters: { claude: new MockAdapter('claude', () => ({ text: 'reply' })) },
}));
let home: string, dir: string;
beforeEach(() => {
  home = tempDir();
  dir = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => vi.unstubAllEnvs());

async function recorded() {
  expect(loadWorkspace(dir)).toBeNull();
  const sessions = client();
  const { workspace } = await sessions.open(dir);
  const cid = workspace.state.conversationId;
  await sessions.chat(dir, 'previous valid message');
  sessions.action(dir, { type: 'rename-conversation', from: cid, title: 'new name' });
  const file = workspacePaths(dir).current;
  const valid = loadWorkspace(dir)!;
  const broken = readFileSync(file).subarray(0, -3);
  writeFileSync(file, broken);
  return { sessions, cid, file, broken, valid };
}

it.each(['restore', 'new'] as const)('preserves truncated bytes and allows explicit %s before the next message', async (choice) => {
  const { cid, file, broken, valid } = await recorded();
  expect(() => loadWorkspace(dir)).toThrow('损坏');
  const sessions = client();
  const error = await sessions.open(dir).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CorruptWorkspaceError);
  if (!(error instanceof CorruptWorkspaceError)) throw Error('expected read failure');
  expect(error.path).toBe(file);
  expect(error.canRestore).toBe(true);
  expect(() => saveWorkspace(dir, valid)).toThrow(CorruptWorkspaceError);
  expect(readFileSync(file)).toEqual(broken);
  error.recover(choice);
  const { workspace } = await sessions.open(dir);
  expect(workspace.state.conversationId === cid).toBe(choice === 'restore');
  await sessions.chat(dir, 'after recovery');
  expect(workspace.state.messages.some((m) => m.content === 'previous valid message')).toBe(choice === 'restore');
  expect(loadWorkspace(dir)?.messages.some((m) => m.content === 'after recovery')).toBe(true);
  const backups = join(home, 'backups');
  expect(readdirSync(backups).some((name) => readFileSync(join(backups, name)).equals(broken))).toBe(true);
});

it('rechecks a cached session and drops its stale in-memory history after recovery', async () => {
  const { sessions, cid } = await recorded();
  const error = await sessions.open(dir).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CorruptWorkspaceError);
  if (!(error instanceof CorruptWorkspaceError)) throw Error('expected read failure');
  error.recover('new');
  const { workspace, hub } = await sessions.open(dir);
  expect(workspace.state.conversationId).not.toBe(cid);
  expect(workspace.state.messages).toEqual([]);
  expect(hub?.lead.history).toEqual([]);
});

it('allows only a new conversation when there is no valid previous version', async () => {
  const file = workspacePaths(dir).current;
  mkdirSync(join(home, 'workspaces'));
  writeFileSync(file, '{');
  const error = await client().open(dir).catch((e: unknown) => e);
  if (!(error instanceof CorruptWorkspaceError)) throw Error('expected read failure');
  expect(error.canRestore).toBe(false);
  expect(() => error.recover('restore')).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('{');
  error.recover('new');
  expect(loadWorkspace(dir)?.messages).toEqual([]);
});

it('rejects malformed records and stale recovery choices', async () => {
  const { file } = await recorded();
  writeFileSync(file, '{}');
  const error = await client().open(dir).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CorruptWorkspaceError);
  if (!(error instanceof CorruptWorkspaceError)) throw Error('expected read failure');
  writeFileSync(file, 'a different record');
  expect(() => error.recover('new')).toThrow('变化');
  expect(readFileSync(file, 'utf8')).toBe('a different record');
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('distinguishes read denial from corruption', async () => {
  const { file, broken } = await recorded();
  chmodSync(file, 0);
  try {
    expect(() => loadWorkspace(dir)).toThrow('权限');
    await expect(client().open(dir)).rejects.toThrow('权限');
  } finally {
    chmodSync(file, 0o600);
  }
  expect(readFileSync(file)).toEqual(broken);
});
