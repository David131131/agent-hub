import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { editorCommand } from '../desktop/electron/editorCommands.js';
import { searchContent } from '../desktop/electron/editor/search.js';
import { ProjectTerminals, terminalEnvironment } from '../desktop/electron/development/terminal.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { tempDir } from './helpers.js';

let base: string, dir: string;
beforeEach(() => {
  base = tempDir('hub-dev-');
  dir = join(base, 'workspace');
  mkdirSync(dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { force: true, recursive: true });
});
const scope = () => ({ dir, projectKey: projectKey(dir) });
const query = { text: 'cost', matchCase: false, wholeWord: false };

it('searches exact text and reports one-based UTF-16 locations in ordinary files', async () => {
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/price.ts'), '\uFEFFlet a = 1;\r\n🍎Cost + cost_x + cost. + $cost+cost中\r\n');
  writeFileSync(join(dir, 'auth.json'), 'cost');
  writeFileSync(join(dir, 'secret.env'), 'cost');
  writeFileSync(join(dir, 'binary'), '\0cost');
  const result = await searchContent(dir, { ...query, wholeWord: true });
  expect(result.files).toBe(1);
  expect(result.matches.map((m) => [m.line, m.column])).toEqual([
    [2, 3],
    [2, 19],
  ]);
  expect(result.matches.every((m) => /^cost$/i.test(m.excerpt.slice(m.offset, m.offset + m.length)))).toBe(true);
  expect((await searchContent(dir, { ...query, matchCase: true })).matches).toHaveLength(4);
  expect((await searchContent(dir, { ...query, text: 'cost.' })).matches).toHaveLength(1);
  expect((await searchContent(dir, { ...query, text: '.*' })).matches).toHaveLength(0);
});
it('limits matches, cancels replaced searches and rejects stale roots', async () => {
  for (let i = 0; i < 160; i++) writeFileSync(join(dir, i + '.ts'), 'cost\n'.repeat(81));
  const source = scope();
  const one = searchContent(dir, query);
  const two = searchContent(dir, query);
  await expect(one).rejects.toMatchObject({ reason: 'stale' });
  const result = await two;
  expect(result.matches).toHaveLength(300);
  expect(result.truncated).toBe(true);
  renameSync(dir, dir + '-saved');
  mkdirSync(dir);
  const outcome = await editorCommand(
    { previewRoot: () => dir, withIdleProject: vi.fn() },
    { editorActivity: () => undefined },
    { type: 'search', source, query },
    () => false,
  );
  expect(outcome).toEqual({ ok: false, error: 'stale' });
});
it('never accepts an arbitrary start command, candidate shell, expression or oversized input', () => {
  const open = { ...scope(), id: randomUUID(), type: 'open', cols: 70, rows: 10 };
  validateIpc('hub:terminal', [open]);
  for (const bad of [
    { data: 'x' },
    { exe: 'other' },
    { args: [] },
    { env: {} },
    { candidate: {} },
    { cols: 22.2 },
    { rows: 500 },
    { projectKey: '' },
  ])
    expect(() => validateIpc('hub:terminal', [{ ...open, ...bad }])).toThrow();
  expect(() =>
    validateIpc('hub:terminal', [{ ...scope(), id: open.id, type: 'input', data: 'X'.repeat(32769) }]),
  ).toThrow();
  const q = { type: 'search', source: scope(), query };
  validateIpc('hub:editor', [q]);
  for (const bad of [{ text: '' }, { text: '\n' }, { regex: true }, { text: 'x'.repeat(161) }])
    expect(() => validateIpc('hub:editor', [{ ...q, query: { ...query, ...bad } }])).toThrow();
});
function host(confirm: () => Promise<boolean> = async () => true) {
  const output = vi.fn();
  let data: (s: string) => void = () => {};
  const fake = {
    pid: -1,
    onExit: vi.fn(),
    onData: (cb: typeof data) => {
      data = cb;
      return { dispose() {} };
    },
    kill: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  };
  const spawn = vi.fn(() => fake);
  const focused = vi.fn(() => true);
  const manager = new ProjectTerminals({ root: () => dir, confirm, emit: output, focused }, spawn);
  const ids = { ...scope(), id: randomUUID() };
  const open = { ...ids, type: 'open' as const, cols: 80, rows: 20 };
  return { manager, output, focused, fake, spawn, send: (v: string) => data(v), ids, open };
}
it('binds to one identity, stops on stale project, applies backpressure and ignores late data', async () => {
  const { manager, output, focused, fake, send, ids, open } = host();
  expect(await manager.handle(open)).toBe(true);
  expect(await manager.handle(open)).toBe(false);
  const input = { type: 'input' as const, ...ids, data: 'test' };
  focused.mockReturnValueOnce(false);
  expect(await manager.handle(input)).toBe(false);
  expect(await manager.handle({ ...input, dir: base })).toBe(false);
  expect(await manager.handle({ ...input, id: randomUUID() })).toBe(false);
  expect(await manager.handle(input)).toBe(true);
  expect(fake.write).toHaveBeenCalledTimes(1);
  send('x'.repeat(131072));
  expect(fake.pause).toHaveBeenCalledOnce();
  expect(await manager.handle({ ...ids, type: 'ack', count: 131073 })).toBe(false);
  expect(await manager.handle({ ...ids, type: 'ack', count: 131072 })).toBe(true);
  expect(fake.resume).toHaveBeenCalledOnce();
  renameSync(dir, dir + 'old');
  mkdirSync(dir);
  expect(await manager.handle(input)).toBe(false);
  expect(manager.busy).toBe(false);
  send('stale');
  expect(output).toHaveBeenCalledTimes(2);
  expect(fake.kill).toHaveBeenCalledOnce();
});
it('does not spawn if denied or closed during approval', async () => {
  const denied = host(async () => false);
  expect(await denied.manager.handle(denied.open)).toBe(false);
  expect(denied.spawn).not.toHaveBeenCalled();
  let finish!: (value: boolean) => void;
  const { manager, open, spawn } = host(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = manager.handle(open);
  manager.close();
  finish(true);
  expect(await pending).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
});
it('does not forward credentials or startup options', () => {
  vi.stubEnv('AGENT_HUB_HOME', 'private');
  vi.stubEnv('ANTHROPIC_API_KEY', 'secret');
  vi.stubEnv('NODE_OPTIONS', '--noop');
  expect(JSON.stringify(terminalEnvironment(dir))).not.toMatch(/AGENT_HUB_HOME|ANTHROPIC|NODE_OPTIONS/);
});
