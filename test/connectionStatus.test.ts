import { expect, it, vi } from 'vitest';
import { ConfigSchema, createAdapters, Hub } from '../src/core/index.js';
import { loginCommandText } from '../desktop/electron/env.js';

it('isolates a failed probe and only marks explicitly tested accounts', async () => {
  const { claude, codex, gemini } = createAdapters(ConfigSchema.parse({}));
  claude.detect = vi.fn().mockRejectedValue(Error('test-key-not-for-display'));
  for (const agent of [codex, gemini]) {
    agent.detect = vi.fn().mockResolvedValue({ id: agent.id, name: agent.name, installed: true, auth: 'ok' });
  }
  const statuses = await Hub.detect({ claude, codex, gemini }, true, ['codex']);
  expect(statuses.find((s) => s.id === 'claude')).toMatchObject({
    installed: false,
    auth: 'missing',
    detail: expect.stringMatching(/重新检测/),
  });
  expect(JSON.stringify(statuses)).not.toContain('test-key-not-for-display');
  expect(statuses.filter((s) => s.pingPassed).map((s) => s.id)).toEqual(['codex']);
  expect(gemini.detect).toHaveBeenCalledWith({ ping: false });
  expect((await Hub.detect({ codex }))[0]?.pingPassed).toBeFalsy();
});

it('retains command validation before terminal dispatch', () => {
  expect(() => loginCommandText({ cmd: '', args: [] })).toThrow(/无效/);
  expect(() => loginCommandText({ cmd: 'codex', args: ['login\nother'] })).toThrow(/无效/);
});
