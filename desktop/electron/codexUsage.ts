import pkg from '../package.json' with { type: 'json' };
import { resolveCommand, windows } from '../../src/core/commands.js';
import { stopWindowsTree } from '../../src/core/exec.js';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentQuota, QuotaBucket } from '../src/shared/types.js';

interface LimitWindow {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null; // Unix seconds
}

interface Snapshot {
  primary?: LimitWindow | null;
  secondary?: LimitWindow | null;
}

interface RateLimitsResponse {
  rateLimits?: Snapshot;
  rateLimitsByLimitId?: { codex?: Snapshot } | null;
}

function fail(note: string): AgentQuota {
  return { id: 'codex', supported: true, available: false, buckets: [], note };
}

export function parseCodexQuota(data: RateLimitsResponse): AgentQuota {
  // Prefer the account's Codex pool over any model-specific limits.
  const limits = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
  const buckets: QuotaBucket[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const limit = limits?.[key];
    if (!limit || !Number.isFinite(limit.usedPercent)) continue;
    const mins = limit.windowDurationMins;
    const window = mins === 300 ? '5h' : mins === 10080 ? 'weekly' : 'other';
    const label =
      window === '5h'
        ? '5h'
        : window === 'weekly'
          ? '周'
          : mins && mins > 0
            ? mins % 60 === 0
              ? `${mins / 60}h`
              : `${mins}m`
            : '额度';
    const reset = typeof limit.resetsAt === 'number' ? new Date(limit.resetsAt * 1000) : undefined;
    buckets.push({
      id: `codex-${key}`,
      label,
      window,
      remainingFraction: (100 - Math.max(0, Math.min(100, limit.usedPercent))) / 100,
      resetTime: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : undefined,
    });
  }
  if (!buckets.length) return fail('暂无额度数据');
  const order = { '5h': 0, weekly: 1, other: 2 };
  buckets.sort((a, b) => order[a.window] - order[b.window]);
  return { id: 'codex', supported: true, available: true, buckets };
}

// One short-lived stdio connection per refresh. The CLI manages authentication;
// no chat thread, model request, or direct credential access is needed.
function readQuota(bin: string): Promise<AgentQuota> {
  return new Promise<AgentQuota>((resolve) => {
    let command;
    try {
      command = resolveCommand(bin, ['app-server']);
    } catch {
      return resolve(fail('未检测到 Codex CLI'));
    }
    const child = spawn(command.cmd, command.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    liveServers.add(child);
    child.once('close', () => liveServers.delete(child));
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => finish(fail('查询超时')), 12_000);
    let done = false;
    function finish(value: AgentQuota) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        if (windows) stopWindowsTree(child);
        else child.kill();
        const killTimer = setTimeout(() => child.kill('SIGKILL'), 1500);
        killTimer.unref();
        child.once('close', () => clearTimeout(killTimer));
      }
      resolve(value);
    }
    const unavailable = () => finish(fail('无法读取额度'));
    child.once('error', (e: NodeJS.ErrnoException) => finish(fail(e.code === 'ENOENT' ? '未安装' : '启动失败')));
    child.once('close', unavailable);
    child.stdin.on('error', unavailable);
    lines.on('error', unavailable);

    const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
    let expected = 1;
    lines.on('line', (line) => {
      if (done) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.id !== expected || msg.method) return;
      if (msg.error) {
        const message = String(msg.error.message);
        if (/auth|login|sign in|chatgpt|api key|401/i.test(message)) return finish(fail('请用 ChatGPT 登录'));
        if (msg.error.code === -32601) return finish(fail('请更新 Codex CLI'));
        return unavailable();
      }
      if (!msg.result) return unavailable();
      if (expected === 1) {
        expected = 2;
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
      } else {
        finish(parseCodexQuota(msg.result));
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'agent_hub', title: 'Agent Hub', version: pkg.version } },
    });
  }).catch(() => fail('启动失败'));
}

// Focus events can coincide with the periodic refresh.
const CACHE_MS = 45_000;
const liveServers = new Set<ReturnType<typeof spawn>>();
export function stopQuotaServers() {
  pending.clear();
  resultCache.clear();
  for (const child of liveServers)
    if (child.exitCode === null && child.signalCode === null) {
      if (windows) stopWindowsTree(child);
      else child.kill('SIGKILL');
    }
}
const pending = new Map<string, Promise<AgentQuota>>();
const resultCache = new Map<string, { at: number; value: AgentQuota }>();

export function fetchCodexQuota(bin: string, force = false): Promise<AgentQuota> {
  if (!force) {
    const cached = resultCache.get(bin);
    if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  }
  const active = pending.get(bin);
  if (active) return active;
  const request = readQuota(bin)
    .then((value) => {
      if (pending.get(bin) === request && value.available) resultCache.set(bin, { at: Date.now(), value });
      return value;
    })
    .finally(() => { if (pending.get(bin) === request) pending.delete(bin); });
  pending.set(bin, request);
  return request;
}
