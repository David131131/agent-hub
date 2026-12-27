import { validSelection } from '../../references/native.js';
import { containsSecret } from '../../assistance.js';
import { isAbsolute } from 'node:path';
import { agentMeta, isAgentId, providerId, supportsRole, type AgentId } from '../../registry.js';
import { activityLabel, reportTool } from '../../toolProgress.js';
import type { AgentRunResult } from '../../types.js';
import type { NativeCapabilitiesFor, RunNativeTurn } from '../contract.js';
import { codexWorkOptions, uuid } from './codex.js';
import { beginDispatch, claimThread } from './scheduler.js';
export { withNativeSlot, type NativeSlot } from './scheduler.js';

export type { NativeSteer } from '../contract.js';

export function supportsNativeSteer(member: AgentId, cliVersion?: string) {
  return (
    process.platform === 'darwin' &&
    isAgentId(member) &&
    providerId(member) === 'codex' &&
    typeof cliVersion === 'string' &&
    /^(?:codex-cli )?0\.179\.0$/.test(cliVersion)
  );
}

export const nativeCapabilities: NativeCapabilitiesFor = (member, version) => {
  if (!supportsRole(member, 'worker'))
    return { resume: 'history', steer: 'unsupported', note: '该成员没有原生执行入口。' };
  if (providerId(member) === 'codex')
    return {
      resume: 'native',
      steer: 'experimental',
      note: supportsNativeSteer(member, version)
        ? '可选择原生运行中追加，收到本轮确认后才显示已送达。'
        : '按原生线程 ID 续接，逐轮核对。当前执行中只能暂存下一轮草稿。',
    };
  if (providerId(member) === 'dsh' && version && /\b0\.[01]\./.test(version))
    return { resume: 'history', steer: 'unsupported', note: '此 DSH 版本不支持当前工作协议，请先升级。' };
  return {
    resume: agentMeta(member).session === 'native' ? 'native' : 'history',
    steer: 'unsupported',
    note: '原生续接以同一会话 ID 的实际回执为准。',
  };
};

function validSession(member: AgentId, id: unknown): id is string {
  switch (providerId(member)) {
    case 'codex':
    case 'claude':
      return uuid(id);
    case 'gemini':
      return (
        typeof id === 'string' &&
        /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) &&
        !/^(?:last|latest|current|new|all|continue|resume)$/i.test(id)
      );
    case 'dsh':
      return typeof id === 'string' && /^session-[a-z0-9-]{1,100}$/i.test(id);
    default:
      return false;
  }
}

// Auth failures must still reach the assistance handler, but a CLI tail may
// contain secrets or the opaque thread ID. Never persist the raw trace.
function diagnostic(error: string | undefined, requested: string | undefined, returned: string | undefined) {
  if (!error) return '原生成员执行失败，请检查本机 CLI 和授权。';
  const tail = error.slice(-2400);
  if (containsSecret(tail) || /\b(?:bearer|basic)\s+\S+|(?:api[_-]?key|session[_-]?id|cookie)\s*[:=]/i.test(tail))
    return /login required|not logged in|登录已失效|请先登录|\b401\b/i.test(tail)
      ? '登录已失效，请在官方客户端重新登录。'
      : '原生成员执行失败，诊断中含敏感信息，已隐藏。';
  let safe = tail.replace(/\b[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/gi, '[会话标识]');
  for (const value of [requested, returned]) {
    if (typeof value === 'string' && value.length > 0 && value.length <= 180)
      safe = safe.replaceAll(value, '[会话标识]');
  }
  return safe.slice(-800);
}

function rejected(error: string) {
  return {
    ok: false,
    dispatched: false,
    continuity: 'unverified' as const,
    error,
    text: '',
    stdout: '',
    stderr: '',
    exitCode: null,
    durationMs: 0,
  };
}

// The caller owns the candidate, authorization, prompt, account binding and
// meter. This layer calls exactly that worker once and never invents history.
export const runNativeTurn: RunNativeTurn = async ({
  adapter,
  member,
  requestId,
  prompt,
  options,
  cliVersion,
  onSteer,
}) => {
  const { signal, resumeId, onOutput } = options;
  signal?.throwIfAborted();
  if (
    !isAgentId(member) ||
    adapter.id !== member ||
    !supportsRole(member, 'worker') ||
    nativeCapabilities(member, cliVersion).resume !== 'native'
  )
    return rejected('原生成员或版本不匹配，未派发工作。');
  if (
    !requestId.trim() ||
    !isAbsolute(options.cwd) ||
    options.mode !== 'worker' ||
    options.isolatedMedia ||
    (options.workerAccess !== 'auto' && options.workerAccess !== 'full')
  )
    return rejected('缺少本次工作的执行授权或固定目录，未派发工作。');
  if (!validSelection(member, options)) return rejected('附件已失效或接收成员已改变，未派发工作。');
  if (resumeId !== undefined && !validSession(member, resumeId))
    return rejected('原生会话标识无效，请核对原工作会话。');
  if (onSteer !== undefined && (typeof onSteer !== 'function' || !supportsNativeSteer(member, cliVersion) || !signal))
    return rejected('当前成员或版本无法确认运行中追加，未派发工作。');
  beginDispatch(member, requestId, options);
  const bound = { ...options };
  let active = true;
  let processEvents = false;
  const onCheck = options.onNativeCheck;
  if (onCheck) {
    if (providerId(member) !== 'codex' || onSteer || options.isolatedMedia) delete bound.onNativeCheck;
    else
      bound.onNativeCheck = ({ kind, key, result }) => {
        if (
          !active ||
          signal?.aborted ||
          !['test', 'typecheck', 'build', 'lint'].includes(kind) ||
          typeof key !== 'string' ||
          !/^[a-f0-9]{32,64}$/.test(key) ||
          (result !== 'passed' && result !== 'failed')
        )
          return;
        return onCheck({ kind, key, result });
      };
  }
  if (options.onProcess)
    bound.onProcess = (event) => {
      if (!active || signal?.aborted || (event !== 'spawn' && event !== 'output')) return;
      processEvents = true;
      options.onProcess?.(event);
    };
  if (onOutput)
    bound.onOutput = (chunk, _stream, tool) => {
      if (!active || signal?.aborted) return;
      // Adapters without process hooks can still prove output, never its meaning.
      if (!processEvents && chunk) options.onProcess?.('output');
      if (tool && activityLabel(tool)) reportTool(onOutput, agentMeta(member).shortName, tool);
    };
  let result: AgentRunResult;
  try {
    result = await adapter.run(prompt, providerId(member) === 'codex' ? codexWorkOptions(bound, onSteer) : bound);
  } finally {
    active = false;
  }
  signal?.throwIfAborted();
  const { sessionId, ...rest } = result;
  const safe: AgentRunResult = { ...rest, error: undefined, stdout: '', stderr: '' };
  if (!result.ok) {
    // A missing native session is terminal. Avoid prodding the ordinary
    // assistance path into re-dispatching this prompt with portable history.
    const missing =
      resumeId &&
      /no rollout found|no conversation found|session (?:not found|has expired)|invalid session id|unknown session/i.test(
        [result.error, result.stderr].join('\n'),
      );
    return {
      ...safe,
      continuity: 'unverified',
      text: '',
      structured: undefined,
      error: missing
        ? '无法恢复指定的原生会话。已保留工作现场，未自动重发。'
        : diagnostic(result.error, resumeId, sessionId),
    };
  }
  if (resumeId !== undefined && sessionId !== resumeId) {
    return {
      ...safe,
      ok: false,
      continuity: 'unverified',
      text: '',
      structured: undefined,
      error: '未收到同一原生会话的回执，请检查候选文件。已停止，未自动重发。',
    };
  }
  if (!validSession(member, sessionId)) return { ...safe, continuity: 'unverified' };
  claimThread(sessionId);
  return { ...safe, sessionId, continuity: resumeId ? 'verified' : 'new' };
};
