import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { providerId, type AgentId } from '../registry.js';
import type { AgentRunOptions } from '../types.js';

export type PageAction = 'check' | 'result' | 'failures' | 'recheck';
type Handler = (action: PageAction, signal: AbortSignal) => Promise<string>;
type RequestId = string | number;
const actions: PageAction[] = ['check', 'result', 'failures', 'recheck'];
const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const validId = (id: unknown): id is RequestId =>
  (typeof id === 'string' && id.length <= 128) || (typeof id === 'number' && Number.isSafeInteger(id));

const pageTool = {
  name: 'validate_page',
  description:
    'Batch offline index.html checks on this worktree. No paths, commands or network. Default check. Recheck reruns.',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', enum: actions } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
};

// The native CLI speaks stdio. The entire protocol, authority and evaluator stay
// in the main process. No script is read from the project or left on disk.
const proxy = [
  'const s=require("node:net").createConnection(process.argv[1]);',
  's.on("connect",()=>{s.write(process.argv[2]+"\\n");process.stdin.pipe(s).pipe(process.stdout)});',
  's.on("error",()=>process.exit(1));s.on("close",()=>process.exit());',
  'process.stdin.on("end",()=>s.end());process.stdout.on("error",()=>process.exit());',
].join('');

function serve(socket: Socket, secret: string, handler: Handler, stopped: AbortSignal) {
  let step = 0,
    buffered = '',
    count = 0;
  const abort = new AbortController();
  const lost = AbortSignal.any([stopped, abort.signal]);
  const seen = new Set<RequestId>();
  let running: { id: RequestId; stop: AbortController } | undefined;
  function reply(id: RequestId, body: object) {
    if (!lost.aborted && !socket.destroyed) socket.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
  }
  function message(raw: string) {
    if (step === 0) {
      if (raw !== secret) throw Error();
      step++;
      return;
    }
    const m: unknown = JSON.parse(raw);
    if (!object(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') throw Error();
    const { id, params: p, method } = m;
    if (id === undefined) {
      if (step === 2 && method === 'notifications/initialized') step++;
      if (running && method === 'notifications/cancelled' && object(p) && running.id === p.requestId)
        running.stop.abort();
      return;
    }
    if (!validId(id)) throw Error();
    const error = (code: number) => reply(id, { error: { code, message: 'Request unavailable' } });
    if (method === 'ping') return reply(id, { result: {} });
    if (method === 'initialize' && step === 1 && object(p)) {
      const protocolVersion =
        typeof p.protocolVersion === 'string' && versions.includes(p.protocolVersion)
          ? p.protocolVersion
          : '2025-06-18';
      step++;
      return reply(id, {
        result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Agent Hub', version: '1' } },
      });
    }
    if (step !== 3) return error(-32600);
    if (method === 'tools/list') return reply(id, { result: { tools: [pageTool] } });
    if (method !== 'tools/call') return error(-32601);
    if (
      !object(p) ||
      p.name !== pageTool.name ||
      Object.keys(p).some((k) => !['name', 'arguments', '_meta'].includes(k))
    )
      return error(-32602);
    const args = p.arguments === undefined ? {} : p.arguments;
    if (!object(args) || Object.keys(args).some((k) => k !== 'action')) return error(-32602);
    const action = Object.hasOwn(args, 'action') ? args.action : 'check';
    if (!actions.includes(action as PageAction)) return error(-32602);
    if (running || seen.has(id) || seen.size >= 16) return error(-32000);
    seen.add(id);
    const stop = new AbortController();
    running = { id, stop };
    const signal = AbortSignal.any([lost, stop.signal, AbortSignal.timeout(32_000)]);
    const finish = (text: string, failed: boolean) => {
      running = undefined;
      if (!stop.signal.aborted) reply(id, { result: { isError: failed, content: [{ type: 'text', text }] } });
    };
    void (async () => {
      try {
        const text = await handler(action as PageAction, signal);
        signal.throwIfAborted();
        if (!text || text.length > 1200) throw Error();
        finish(text, false);
      } catch {
        finish('未获得当前页面的有效证据。按原权限继续或标明未验。', true);
      }
    })();
  }
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.once('close', () => abort.abort());
  socket.on('data', (bytes) => {
    try {
      buffered += bytes;
      while (buffered.includes('\n')) {
        const i = buffered.indexOf('\n');
        if (i > 16384 || ++count > 160) throw Error();
        message(buffered.slice(0, i).replace(/\r$/, ''));
        buffered = buffered.slice(i + 1);
      }
      if (buffered.length > 16384) throw Error();
    } catch {
      abort.abort();
      socket.destroy();
    }
  });
}

const key = Symbol('authorized-page-check');
type WithPage = AgentRunOptions & { [key]?: { cwd: string; live: () => boolean; override: string } };

// One verified client/transport. In particular app-server, read-only
// consultations and image generation never inherit this option.
export function supportsPageTool(agent: AgentId, version: string | undefined, liveInput?: boolean) {
  return (
    !liveInput &&
    process.platform === 'darwin' &&
    providerId(agent) === 'codex' &&
    /^(?:codex-cli )?0\.179\.0$/.test(version || '')
  );
}

export function pageArgs(opts: AgentRunOptions): string[] {
  const p = (opts as WithPage)[key];
  return p &&
    p.cwd === opts.cwd &&
    p.live() &&
    opts.mode === 'worker' &&
    !opts.isolatedMedia &&
    (opts.workerAccess === 'auto' || opts.workerAccess === 'full')
    ? ['-c', p.override]
    : [];
}

export async function openPageTool(cwd: string, parent: AbortSignal, handler: Handler) {
  parent.throwIfAborted();
  // Use a short private directory. macOS limits AF_UNIX names to 104 bytes.
  const dir = await mkdtemp('/tmp/agent-hub-page-');
  const path = join(dir, 'check');
  const secret = randomBytes(24).toString('hex');
  const serverId = 'hub_' + randomBytes(6).toString('hex');
  const controller = new AbortController();
  const server = createServer();
  const client = new Set<Socket>();
  let cleanup: Promise<void> | undefined;
  function close() {
    if (!cleanup) {
      controller.abort();
      parent.removeEventListener('abort', stop);
      for (const socket of client) socket.destroy();
      server.close();
      cleanup = rm(dir, { force: true, recursive: true, maxRetries: 2 }).catch(() => {});
    }
    return cleanup;
  }
  function stop() {
    void close();
  }
  try {
    server.maxConnections = 1;
    server.on('connection', (socket) => {
      if (controller.signal.aborted) return socket.destroy();
      client.add(socket);
      socket.once('close', () => client.delete(socket));
      serve(socket, secret, handler, controller.signal);
    });
    server.listen(path);
    await once(server, 'listening');
    server.on('error', stop);
    parent.throwIfAborted();
    parent.addEventListener('abort', stop, { once: true });
    const args = JSON.stringify(['-e', proxy, path, secret]);
    const env = '{ELECTRON_RUN_AS_NODE="1",NODE_OPTIONS="",NODE_PATH=""}';
    const override =
      'mcp_servers.' +
      serverId +
      '={command=' +
      JSON.stringify(process.execPath) +
      ',args=' +
      args +
      ',cwd="/private/tmp",env=' +
      env +
      '}';
    return {
      close,
      bind(opts: AgentRunOptions): AgentRunOptions {
        const out: WithPage = { ...opts, [key]: { cwd, override, live: () => !controller.signal.aborted } };
        return out;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
