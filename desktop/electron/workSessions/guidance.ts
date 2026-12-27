import { tr } from '../../src/i18n/index.js';
import type { NativeSteer } from '../../../src/core/workSessions/contract.js';
import { checkBudget, meterTurn } from '../../../src/core/usageStore.js';
import type { WorkCommand, WorkRound, WorkSession } from '../../src/shared/workSessions.js';

type Request = Extract<WorkCommand, { type: 'steer' }>;
export type Guide = (request: Request) => Promise<void>;

interface Context {
  onInstruction?: () => void;
  dir: string;
  session: WorkSession;
  round: WorkRound;
  signal: AbortSignal;
  check: () => Promise<void>;
  save: () => void;
  notify: () => void;
  setGuide: (guide?: Guide) => void;
  confirm: (detail: string, signal: AbortSignal) => Promise<boolean>;
}

// A live capability exists only in this process. Neither native IDs nor a
// reusable permission are sent to the renderer or written to the session file.
export function guidanceBridge(ctx: Context) {
  const { round, session, signal, dir } = ctx;
  let owner: AbortController | undefined;
  let pending: Promise<void> | undefined;
  let closed = false;
  const unavailable = () => Error('补充目标已变化，请核对本轮状态。草稿已保留。');

  async function submit(request: Request, steer: NativeSteer, scope: AbortController) {
    const { guidanceId: id, text } = request;
    const current = () => {
      if (
        closed ||
        owner !== scope ||
        scope.signal.aborted ||
        signal.aborted ||
        round.phase !== 'running' ||
        round.ended ||
        session.rounds.at(-1) !== round ||
        round.id !== request.requestId ||
        session.id !== request.id ||
        session.member.fingerprint !== request.fingerprint ||
        session.draft.trim() !== text.trim()
      )
        throw unavailable();
    };
    current();
    if (round.guidance?.some((g) => g.id === id || (g.status !== 'rejected' && g.text.trim() === text.trim())))
      throw Error('这条补充已处理，请核对回执。');
    if ((round.guidance?.length ?? 0) >= 16) throw Error('本轮已达补充上限，请保留下一轮草稿。');
    checkBudget(dir);
    const approved = await ctx.confirm(
      [
        tr("实时补充 · ") + session.member.label + ' · ' + session.title,
        tr("发送给当前正在工作的原生成员。会占用一次项目调用额度，可能产生额外模型消耗。"),
        tr("只补充本轮要求，沿用已授权的工具和权限。"),
        text,
      ].join('\n\n'),
      scope.signal,
    );
    if (!approved) throw Error('未发送补充，已保留草稿。');
    current();
    await ctx.check();
    current();
    checkBudget(dir);
    const receipt: NonNullable<WorkRound['guidance']>[number] = { id, text, at: Date.now(), status: 'sending' };
    ctx.onInstruction?.();
    round.guidance = [...(round.guidance ?? []), receipt];
    try {
      ctx.save();
    } catch (error) {
      round.guidance.pop();
      throw error;
    }
    ctx.notify();
    let attempted = false;
    try {
      const response = await meterTurn(
        dir,
        session.member.id,
        { kind: 'task', continuation: 'steer', contextChars: { prompt: text.length }, runId: round.id, taskId: round.taskId, taskType: 'general' },
        scope.signal,
        async () => {
          try {
            current();
          } catch {
            return { ok: false, dispatched: false, text: '', stderr: '', stdout: '', exitCode: null, durationMs: 0 };
          }
          attempted = true;
          const result = await steer(text);
          // Token totals belong to the enclosing native turn. A receipt only
          // accounts for the extra dispatch, never the same tokens twice.
          return {
            ok: result.ok,
            dispatched: result.dispatched,
            text: '',
            stderr: '',
            stdout: '',
            exitCode: null,
            durationMs: Date.now() - receipt.at,
            ...(result.ok ? { tokens: 0 } : {}),
          };
        },
        ctx.check,
      );
      receipt.status = !response.dispatched
        ? 'rejected'
        : response.ok &&
            owner === scope &&
            !scope.signal.aborted &&
            !signal.aborted &&
            round.phase === 'running' &&
            !closed
          ? 'received'
          : 'unknown';
      if (receipt.status === 'received' && session.draft.trim() === text.trim()) session.draft = '';
    } catch (error) {
      receipt.status = attempted ? 'unknown' : 'rejected';
      if (!attempted) throw error;
    } finally {
      ctx.save();
      ctx.notify();
    }
  }
  function bind(steer?: NativeSteer) {
    if (closed) return;
    owner?.abort();
    owner = undefined;
    if (signal.aborted || !steer) {
      ctx.setGuide();
      return;
    }
    const scope = (owner = new AbortController());
    ctx.setGuide((request) => {
      if (pending) throw Error('正在核对上一条补充，请稍候。');
      return (pending = submit(request, steer, scope).finally(() => {
        pending = undefined;
      }));
    });
  }
  const stop = () => bind();
  signal.addEventListener('abort', stop, { once: true });
  return {
    bind,
    async close() {
      signal.removeEventListener('abort', stop);
      bind();
      closed = true;
      // Do not lose an in-flight reservation when the native process exits.
      await pending?.catch(() => undefined);
    },
  };
}
