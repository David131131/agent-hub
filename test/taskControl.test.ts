import { expect, it, vi } from 'vitest';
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
