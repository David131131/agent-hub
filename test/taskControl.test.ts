import { expect, it, vi } from 'vitest';
import { diagnoseTaskFailure } from '../src/core/retry.js';
import { TaskControls, taskCommandSchema } from '../src/core/taskControl.js';

it('only accepts the displayed task action once, with the intended run and recipient', () => {
  const controls = new TaskControls();
  const accept = vi.fn();
  const { control, revoke } = controls.offer({
    runId: '20261221-103005-abcd', taskId: 'page', agent: 'claude', phase: 'running',
    actions: ['pause', 'handoff'], targets: [{ agent: 'codex@UI' }],
  }, accept);
  const { runId, taskId, token } = control;
  const command = { runId, taskId, token, action: 'handoff', agent: 'codex@UI' } as const;
  for (const bad of [
    { ...command, runId: '20261221-103005-aaaa' }, { ...command, taskId: 'elsewhere' },
    { ...command, agent: 'codex' as const }, { ...command, agent: undefined },
    { ...command, action: 'pause' as const }, { ...command, agent: undefined, action: 'stop' as const },
  ]) expect(() => controls.dispatch(bad)).toThrow();
  expect(taskCommandSchema.safeParse({ ...command, workerAccess: 'full' }).success).toBe(false);
  expect(accept).not.toHaveBeenCalled();
  controls.dispatch(command);
  expect(() => controls.dispatch(command)).toThrow();
  expect(accept).toHaveBeenCalledOnce();
  revoke();
});

it.each([
  ['login', 'authentication failed (401)'],
  ['dependency', "Cannot find module 'left-pad'"],
  ['dependency', 'zsh: command not found: vite'],
  ['network', 'fetch failed with ECONNRESET'],
  ['offline', 'connect ECONNREFUSED 127.0.0.1:17771'],
  ['offline', 'HTTP 503 Service Unavailable'],
  ['quota', 'HTTP 429'],
  ['permission', 'EACCES: permission denied'],
  ['conflict', 'CONFLICT (content): Merge conflict in file.ts'],
  ['conflict', 'Unmerged paths: README.md'],
  ['budget', '本项目今日调用预算不足'],
  ['failure', 'unexpected worker error'],
])('classifies a failed worker as %s without copying diagnostics to its card', (kind, error) => {
  const issue = diagnoseTaskFailure({ ok: false, error, text: 'private output', stderr: 'api_key=private-value' });
  expect(issue?.kind).toBe(kind);
  expect(issue?.detail.length).toBeGreaterThan(8);
  expect(JSON.stringify(issue)).not.toContain('private');
  expect(diagnoseTaskFailure({ ok: true, error, text: '', stderr: error })).toBeUndefined();
});
