import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { resolveCommand, windows } from '../../commands.js';
import { stopWindowsTree } from '../../exec.js';
import { extractJson } from '../../json.js';
import { reportedTokens } from '../../adapters/usage.js';
import { assertProject, projectKey } from '../../projectIdentity.js';
import { requireConnection } from '../../providerAccess.js';
import { reportTool } from '../../toolProgress.js';
import type { AgentRunOptions, AgentRunResult } from '../../types.js';
import type { NativeTurn, NativeSteer } from '../contract.js';
import { claimThread } from './scheduler.js';
import { uuid } from './codex.js';

interface Launch {
  bin: string;
  model?: string;
  effort?: string;
  sandbox: string;
  prompt: string;
  env?: NodeJS.ProcessEnv;
  opts: AgentRunOptions;
  onSteer: NonNullable<NativeTurn['onSteer']>;
}

type Fields = Record<string, unknown>;
function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid message');
  return value as Fields;
}
const modes: Record<string, string> = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess',
};
const incompatible = 'Codex 原生协议、工作目录或授权与本轮不一致，已停止，未自动重发。';
const failed = 'Codex 原生调用未完成，已保留工作现场，未自动重发。';
const unknown = '未收到本轮明确回执，无法确认是否送达。请检查当前工作，避免重复发送。';
const unavailable = '本轮无法继续追加，未发送。';
const textInput = (text: string) => ({ type: 'text', text });
const declined = (message = unavailable) => ({ ok: false, dispatched: false, message });

// Server-initiated requests have a separate ID space, even when the IDs
// happen to overlap our own requests. Never grant a new permission here.
function deny(id: unknown, method: string) {
  if (typeof id !== 'number' && typeof id !== 'string') throw Error('invalid server request id');
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { id, result: { decision: 'decline' } };
    case 'item/permissions/requestApproval':
      return { id, result: { permissions: {}, scope: 'turn' } };
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { id, result: { decision: 'abort' } };
    default:
      return { id, error: { code: -32601, message: 'Request not supported' } };
  }
}

function confirms(packet: Fields, thread: string, turn: string) {
  if (!Object.keys(packet).every((key) => ['id', 'result', 'jsonrpc'].includes(key))) return false;
  if ('jsonrpc' in packet && packet.jsonrpc !== '2.0') return false;
  const ack = packet.result;
  return (
    !!ack &&
    typeof ack === 'object' &&
    'turnId' in ack &&
    ack.turnId === turn &&
    (!('threadId' in ack) || ack.threadId === thread) &&
    Object.keys(ack).every((key) => key === 'threadId' || key === 'turnId')
  );
}

// A single process and a single model turn. No shared socket or mutable
// adapter state. Only the stdio peer can acknowledge an in-flight revision.
export async function runAppServer(input: Launch): Promise<AgentRunResult> {
  const { bin, opts, onSteer, model, effort, sandbox, prompt } = input;
  const { signal, cwd, resumeId } = opts;
  const start = Date.now();
  const failure = (error: string): AgentRunResult => ({
    ok: false,
    dispatched: false,
    error,
    text: '',
    stdout: '',
    stderr: '',
    exitCode: null,
    durationMs: Date.now() - start,
  });
  if (
    !signal ||
    signal.aborted ||
    opts.mode !== 'worker' ||
    !opts.workerAccess ||
    opts.isolatedMedia ||
    !Object.hasOwn(modes, sandbox) ||
    (sandbox === 'danger-full-access' && opts.workerAccess !== 'full') ||
    opts.images?.some((path) => !isAbsolute(path))
  )
    return failure(incompatible);

  const env = { ...(input.env ?? process.env) };
  for (const key of Object.keys(env)) {
    if (
      /^AGENT_HUB_(?:[A-Z0-9]+_)?API_KEY$|^(?:NODE_CHANNEL_FD|NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key)
    )
      delete env[key];
  }
  let child: ChildProcessWithoutNullStreams;
  let checkout: string;
  try {
    checkout = projectKey(cwd);
    const command = resolveCommand(bin, ['app-server', '--listen', 'stdio://'], env);
    child = spawn(command.cmd, command.args, { cwd, env, detached: !windows, windowsHide: true, stdio: 'pipe' });
  } catch {
    return failure('无法启动 Codex，请检查客户端安装。');
  }

  return new Promise<AgentRunResult>((resolve) => {
    let thread = '',
      turn = '',
      started = '',
      answer = '',
      tokens: number | undefined,
      lastTotal: number | undefined;
    let sequence = 0,
      sent = false,
      active = false,
      ending = false,
      closed = false,
      completed = false;
    let error = failed;
    let pending:
      { id: number; resolve: (value: Awaited<ReturnType<NativeSteer>>) => void; timeout: NodeJS.Timeout } | undefined;
    const startup = setTimeout(() => stop('Codex 启动超时，未派发工作。'), 30000);
    const deadline = setTimeout(() => stop('Codex 执行超时，已停止。'), opts.timeoutMs || 30 * 60_000);
    let force: NodeJS.Timeout | undefined;
    function notify(handle: NativeSteer | undefined) {
      try {
        onSteer(handle);
      } catch {
        /* An observer cannot interrupt the transport. */
      }
    }
    function settle(ok: boolean) {
      if (!pending) return;
      clearTimeout(pending.timeout);
      pending.resolve({ ok, dispatched: true, message: ok ? '已收到本轮 Codex 追加回执。' : unknown });
      pending = undefined;
    }
    function revoke() {
      settle(false);
      if (!active) return;
      active = false;
      notify(undefined);
    }
    function kill() {
      if (closed || !child.pid) return;
      try {
        if (windows) stopWindowsTree(child);
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    function end(interrupt = false) {
      ending = true;
      clearTimeout(startup);
      clearTimeout(deadline);
      revoke();
      // Ask the official host to interrupt its native tools before the
      // process-group deadline. Reject any subsequent response immediately.
      if (interrupt && turn && child.stdin.writable) {
        child.stdin.end(
          JSON.stringify({ id: ++sequence, method: 'turn/interrupt', params: { threadId: thread, turnId: turn } }) +
            '\n',
        );
      } else child.stdin.end();
      force = setTimeout(kill, interrupt ? 1000 : 2000);
    }
    let errorKind: AgentRunResult['errorKind'];
    function failTurn(detail: unknown) {
      const code =
        detail && typeof detail === 'object' && 'codexErrorInfo' in detail ? detail.codexErrorInfo : undefined;
      if (code === 'unauthorized') {
        errorKind = 'auth';
        return stop('登录已失效，请在官方客户端重新登录。');
      }
      if (
        typeof code === 'string' &&
        /^(?:usageLimitExceeded|rateLimitExceeded|(?:apiKey|project|organization|gateway)SpendLimitExceeded)$/.test(
          code,
        )
      ) {
        errorKind = 'rate-limit';
        return stop('Codex 当前账号额度不足或达到速率限制，未切换成员。');
      }
      stop();
    }
    function stop(message = failed) {
      if (ending) return;
      error = message;
      end(true);
      if (!turn) kill();
    }
    function abort() {
      stop('本轮已取消。');
    }
    function write(packet: Fields) {
      if (ending || signal?.aborted || !child.stdin.writable || child.exitCode !== null || child.signalCode !== null)
        throw Error('closed');
      child.stdin.write(JSON.stringify(packet) + '\n');
    }
    function request(method: string, params: Fields) {
      write({ id: ++sequence, method, params });
      return sequence;
    }
    function check() {
      assertProject(cwd, checkout);
      requireConnection('codex');
      signal?.throwIfAborted();
    }

    const steer: NativeSteer = async (text) => {
      if (
        !active ||
        ending ||
        signal?.aborted ||
        !child.stdin.writable ||
        child.exitCode !== null ||
        child.signalCode !== null
      )
        return declined();
      if (pending) return declined('上一条追加仍在等待回执，未再次发送。');
      if (typeof text !== 'string' || !text.trim() || text.length > 32768 || text.includes('\0'))
        return declined('追加内容为空、过长或无效，未发送。');
      try {
        check();
      } catch {
        revoke();
        return declined();
      }
      return new Promise((resolve) => {
        try {
          const id = request('turn/steer', { threadId: thread, expectedTurnId: turn, input: [textInput(text)] });
          pending = { id, resolve, timeout: setTimeout(revoke, 10000) };
        } catch {
          revoke();
          resolve({ ok: false, dispatched: true, message: unknown });
        }
      });
    };
    function expose() {
      if (!turn || !started || child.exitCode !== null || child.signalCode !== null) return;
      if (turn !== started) throw Error('turn mismatch');
      active = true;
      notify(steer);
    }

    let expected = 0;
    function openThread() {
      const params = { cwd, model, sandbox, approvalPolicy: 'never' };
      expected = resumeId
        ? request('thread/resume', { ...params, threadId: resumeId, excludeTurns: true })
        : request('thread/start', params);
    }
    function verifyThread(value: unknown) {
      const t = object(value);
      if (!uuid(t.id) || (resumeId && t.id !== resumeId) || typeof t.cwd !== 'string' || !isAbsolute(t.cwd))
        throw Error('thread mismatch');
      if (t.status && object(t.status).type === 'active') throw Error('thread already active');
      assertProject(t.cwd, checkout);
      return t.id;
    }
    function response(packet: Fields) {
      if (pending && packet.id === pending.id) {
        if (confirms(packet, thread, turn)) settle(true);
        else revoke();
        return;
      }
      if (!expected || packet.id !== expected) return;
      if ('error' in packet) return stop(sent ? failed : incompatible);
      const result = object(packet.result);
      if (expected === 1) {
        if (typeof result.userAgent !== 'string' || !/^agent_hub\/0\.179\.0(?: |$)/.test(result.userAgent))
          throw Error('version mismatch');
        write({ method: 'initialized' });
        if (resumeId) expected = request('thread/read', { threadId: resumeId, includeTurns: false });
        else openThread();
      } else if (resumeId && expected === 2) {
        verifyThread(result.thread);
        openThread();
      } else if (!sent) {
        thread = verifyThread(result.thread);
        const policy = object(result.sandbox);
        if (
          result.approvalPolicy !== 'never' ||
          policy.type !== modes[sandbox] ||
          typeof result.cwd !== 'string' ||
          !isAbsolute(result.cwd) ||
          (model && model !== result.model) ||
          (policy.type !== 'dangerFullAccess' && policy.networkAccess !== false) ||
          (policy.type === 'workspaceWrite' && (!Array.isArray(policy.writableRoots) || policy.writableRoots.length))
        )
          throw Error('permission mismatch');
        assertProject(result.cwd, checkout);
        check();
        claimThread(thread);
        expected = request('turn/start', {
          threadId: thread,
          cwd,
          approvalPolicy: 'never',
          sandboxPolicy:
            policy.type === 'workspaceWrite'
              ? {
                  type: 'workspaceWrite',
                  writableRoots: [],
                  networkAccess: false,
                  excludeTmpdirEnvVar: policy.excludeTmpdirEnvVar === true,
                  excludeSlashTmp: policy.excludeSlashTmp === true,
                }
              : policy.type === 'readOnly'
                ? { type: 'readOnly', networkAccess: false }
                : { type: 'dangerFullAccess' },
          model,
          effort,
          outputSchema: opts.schema,
          input: [...(opts.images ?? []).map((path) => ({ type: 'localImage', path })), textInput(prompt)],
        });
        sent = true;
        clearTimeout(startup);
      } else {
        const current = object(result.turn);
        if (
          !uuid(current.id) ||
          current.status !== 'inProgress' ||
          ('threadId' in result && result.threadId !== thread)
        )
          throw Error('invalid turn');
        expected = 0;
        turn = current.id;
        expose();
      }
    }
    function event(method: string, params: Fields) {
      if (!sent || params.threadId !== thread) return;
      if (method === 'turn/started') {
        const current = object(params.turn);
        if (started || !uuid(current.id) || current.status !== 'inProgress') throw Error('unexpected turn');
        started = current.id;
        expose();
        return;
      }
      if (method === 'turn/completed') {
        const current = object(params.turn);
        if (!turn || started !== turn || current.id !== turn) return stop();
        if (current.status !== 'completed' || current.error || !answer.trim()) return failTurn(current.error);
        completed = true;
        end();
        return;
      }
      if (!turn || turn !== started || params.turnId !== turn) return;
      if (method === 'thread/tokenUsage/updated') {
        const usage = object(params.tokenUsage),
          total = reportedTokens(usage.total),
          last = reportedTokens(usage.last);
        // total spans earlier turns, and resume may emit an old turn's usage.
        if (
          total === undefined ||
          last === undefined ||
          total < last ||
          (lastTotal !== undefined && total <= lastTotal)
        )
          return;
        tokens = (tokens ?? 0) + (lastTotal === undefined ? last : total - lastTotal);
        lastTotal = total;
      } else if (method === 'item/started') {
        const kind = object(params.item).type;
        if (kind === 'commandExecution') reportTool(opts.onOutput, 'Codex', 'command');
        if (kind === 'fileChange') reportTool(opts.onOutput, 'Codex', 'edit');
        if (kind === 'mcpToolCall') reportTool(opts.onOutput, 'Codex', 'call');
      } else if (method === 'item/completed') {
        const item = object(params.item);
        if (item.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string')
          answer = item.text;
      } else if (method === 'error' && params.willRetry !== true) failTurn(params.error);
    }
    function receive(line: string) {
      const packet = object(JSON.parse(line));
      if (typeof packet.method === 'string') {
        if ('id' in packet) {
          write(deny(packet.id, packet.method));
        } else if (packet.params) event(packet.method, object(packet.params));
      } else if ('id' in packet) response(packet);
    }

    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (ending) return;
      try {
        buffer += chunk;
        let offset: number;
        while (!ending && (offset = buffer.indexOf('\n')) !== -1) {
          if (offset > 8 * 1024 * 1024) throw Error('oversize');
          const line = buffer.slice(0, offset);
          buffer = buffer.slice(offset + 1);
          if (line.trim()) receive(line);
        }
        if (buffer.length > 8 * 1024 * 1024) throw Error('oversize');
      } catch {
        stop(incompatible);
      }
    });
    child.stderr.resume();
    child.once('exit', () => {
      if (!ending) revoke();
    });
    for (const emitter of [child, child.stdin, child.stdout, child.stderr]) emitter.on('error', () => stop());
    child.once('close', (code) => {
      closed = true;
      clearTimeout(force);
      clearTimeout(startup);
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      revoke();
      const structured = opts.schema ? extractJson(answer) : undefined;
      const ok = completed && code === 0 && !signal.aborted && (!opts.schema || !!structured);
      resolve({
        ...failure(error),
        ok,
        exitCode: code,
        dispatched: sent,
        errorKind,
        tokens,
        ...(ok ? { sessionId: thread, text: answer.trim(), structured, error: undefined } : {}),
      });
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) return abort();
    try {
      expected = request('initialize', { clientInfo: { name: 'agent_hub', version: '1.0' } });
    } catch {
      stop();
    }
  });
}
