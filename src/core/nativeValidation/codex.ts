import { createHmac, randomBytes } from 'node:crypto';
import type { AgentRunOptions } from '../types.js';
import type { NativeCheckEvent } from '../validationPolicy.js';
import { uuid } from '../workSessions/native/codex.js';
import { checkKind } from './command.js';

type Frame = { type: string; thread_id?: unknown; turn_id?: unknown; item?: Record<string, unknown> };
type Pending = Pick<NativeCheckEvent, 'kind' | 'key'> & { id: string };
export type CheckOptions = Pick<AgentRunOptions, 'mode' | 'onNativeCheck' | 'isolatedMedia' | 'signal' | 'resumeId'>;

/** One ephemeral observer per exec --json process. No command, output, or
 * session identifier is copied into the public event or progress log. */
export function codexChecks(options?: CheckOptions) {
  if (options?.mode !== 'worker' || options.isolatedMedia || !options.onNativeCheck) return;
  const { signal, resumeId, onNativeCheck } = options;
  const salt = randomBytes(32);
  const seen = new Set<string>();
  const running = new Set<string>();
  let pending: Pending | undefined;
  let thread: string | undefined;
  let active = false;
  let turn: string | undefined;
  let ended = false;

  function stop() {
    ended = true;
    seen.clear();
    running.clear();
    pending = undefined;
  }
  return (frame: Frame) => {
    if (ended || signal?.aborted) return;
    const { type, thread_id, item } = frame;
    if (type === 'thread.started') {
      if (thread || !uuid(thread_id) || (resumeId !== undefined && thread_id !== resumeId)) return stop();
      thread = thread_id;
      return;
    }
    if (
      !thread ||
      (thread_id !== undefined && thread_id !== thread) ||
      type === 'turn.completed' ||
      type === 'turn.failed' ||
      type === 'error'
    )
      return stop();
    if (type === 'turn.started') {
      if (active) return stop();
      if (frame.turn_id !== undefined) {
        if (typeof frame.turn_id !== 'string' || !/^[\w-]{1,128}$/.test(frame.turn_id)) return stop();
        turn = frame.turn_id;
      }
      active = true;
      return;
    }
    if (type !== 'item.started' && type !== 'item.completed') return;
    if (
      (frame.turn_id !== undefined && frame.turn_id !== turn) ||
      (item?.turn_id !== undefined && item.turn_id !== turn)
    )
      return stop();
    if (!active || (item?.thread_id !== undefined && item.thread_id !== thread)) return stop();
    const id = item?.id;
    if (!item || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return stop();
    if (!seen.has(id) && seen.size >= 512) return stop();
    const first = !seen.has(id);
    seen.add(id);
    const started = type === 'item.started';
    if (started) {
      // A second active item makes attribution ambiguous, even for a different tool.
      pending = undefined;
      if (!first) return;
      running.add(id);
      if (running.size !== 1 || item.status !== 'in_progress' || item.exit_code != null) return;
    } else {
      if (!running.delete(id)) {
        if (first && item.type === 'command_execution') pending = undefined;
        return;
      }
      if (pending?.id !== id) return;
    }
    const check = pending;
    pending = undefined;
    if (item.type !== 'command_execution' || typeof item.command !== 'string' || item.error != null) return;
    const kind = checkKind(item.command);
    if (!kind) return;
    const key = createHmac('sha256', salt).update(item.command).digest('hex');
    if (started) {
      pending = { id, kind, key };
      return;
    }
    if (check?.key !== key || check.kind !== kind) return;
    const exit = item.exit_code;
    if (typeof exit !== 'number' || !Number.isInteger(exit) || exit < 0 || exit > 255) return;
    if (item.status !== (exit === 0 ? 'completed' : 'failed')) return;
    try {
      // The same command can fail for a different reason. Don't fingerprint
      // private output or classify those failures as identical.
      const correlation = exit === 0 ? key : randomBytes(32).toString('hex');
      void Promise.resolve(onNativeCheck({ kind, key: correlation, result: exit === 0 ? 'passed' : 'failed' })).catch(
        () => {},
      );
    } catch {
      /* observation is optional */
    }
  };
}
