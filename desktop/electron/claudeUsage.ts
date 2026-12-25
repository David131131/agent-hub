import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../../src/core/exec.js';
import type { AgentQuota, QuotaBucket } from '../src/shared/types.js';

/**
 * Live Claude subscription usage (the same numbers Claude Code's /usage shows).
 *
 * Reads the OAuth token Claude Code already stored when you logged in
 * (macOS Keychain item "Claude Code-credentials", or ~/.claude/.credentials.json),
 * and asks api.anthropic.com/api/oauth/usage for the 5-hour and weekly windows.
 * We never refresh or write the token: if it has expired, running `claude` once refreshes it.
 */

interface OAuthCreds {
  accessToken: string;
  expiresAt?: number; // ms epoch
  subscriptionType?: string;
}

interface UsageLimit {
  utilization?: number | null; // 0..100
  resets_at?: string | number | null;
}

type UsageResponse = Record<string, UsageLimit | null | undefined | unknown>;

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CACHE_MS = 45_000;

let pending: Promise<AgentQuota> | undefined;
let cooldown: { until: number; quota: AgentQuota } | undefined;
let tokenCache: OAuthCreds | undefined;
let resultCache: { at: number; value: AgentQuota } | undefined;

// Consent belongs to the installed app, never to a project or renderer preference.
// Each grant has its own lifetime so a late reply cannot revive a revoked token.
let grant: AbortController | undefined;
export function setClaudeQuotaConsent(enabled: boolean) {
  if (enabled === !!grant) return;
  resetClaudeQuota(enabled);
}

export function invalidateClaudeQuota() {
  resetClaudeQuota(!!grant);
}

function resetClaudeQuota(enabled: boolean) {
  grant?.abort();
  grant = enabled ? new AbortController() : undefined;
  tokenCache = resultCache = cooldown = pending = undefined;
}

export function claudeQuotaGrant() {
  return grant?.signal;
}

export function disabledClaudeQuota() {
  return fail('查询已关闭 · 在账号页开启');
}

function configDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

function parseCreds(raw: string): OAuthCreds | undefined {
  try {
    const j = JSON.parse(raw) as { claudeAiOauth?: Partial<OAuthCreds> };
    const o = j.claudeAiOauth;
    if (o && typeof o.accessToken === 'string' && o.accessToken) {
      return { accessToken: o.accessToken, expiresAt: o.expiresAt, subscriptionType: o.subscriptionType };
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

async function readKeychain(signal: AbortSignal): Promise<OAuthCreds | undefined> {
  if (process.platform !== 'darwin') return undefined;
  const services = ['Claude Code-credentials'];
  if (process.env.CLAUDE_CONFIG_DIR) {
    const suffix = createHash('sha256').update(process.env.CLAUDE_CONFIG_DIR).digest('hex').slice(0, 8);
    services.unshift(`Claude Code-credentials-${suffix}`);
  }
  for (const s of services) {
    if (signal.aborted) return;
    const r = await runCommand('/usr/bin/security', ['find-generic-password', '-s', s, '-w'], { timeoutMs: 15_000, signal });
    if (signal.aborted) return;
    if (r.exitCode === 0) {
      const c = parseCreds(r.stdout.trim());
      if (c) return c;
    } else if (r.exitCode !== 44) {
      // A denied or timed out prompt should not immediately trigger another service.
      return undefined;
    }
  }
  return undefined;
}

function readCredFile(): OAuthCreds | undefined {
  try {
    return parseCreds(readFileSync(join(configDir(), '.credentials.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

function isExpired(c: OAuthCreds): boolean {
  return typeof c.expiresAt === 'number' && c.expiresAt - 60_000 < Date.now();
}

async function getCreds(forceReload: boolean, signal: AbortSignal): Promise<OAuthCreds | undefined> {
  if (signal.aborted) return;
  if (!forceReload && tokenCache && !isExpired(tokenCache)) return tokenCache;
  // Prefer the file when it is fresher; fall back to Keychain (the macOS default).
  const fromFile = readCredFile();
  const c = fromFile && !isExpired(fromFile) ? fromFile : ((await readKeychain(signal)) ?? fromFile);
  if (signal.aborted) return;
  tokenCache = c;
  return c;
}

function toIso(v: unknown): string | undefined {
  if (typeof v === 'string' && v) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const date = new Date(v < 10_000_000_000 ? v * 1000 : v);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return undefined;
}

function bucket(id: string, label: string, window: QuotaBucket['window'], l: unknown): QuotaBucket | undefined {
  const lim = l as UsageLimit | null | undefined;
  if (!lim || typeof lim.utilization !== 'number' || !Number.isFinite(lim.utilization)) return undefined;
  const used = Math.max(0, Math.min(100, lim.utilization));
  return { id, label, window, remainingFraction: 1 - used / 100, resetTime: toIso(lim.resets_at) };
}

function fail(note: string): AgentQuota {
  return { id: 'claude', supported: true, available: false, buckets: [], note };
}

function stale(note: string): AgentQuota {
  return resultCache?.value.available ? { ...resultCache.value, note: `${note} · 上次结果` } : fail(note);
}

async function request(token: string, signal: AbortSignal): Promise<Response> {
  return fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      Accept: 'application/json',
      'User-Agent': 'agent-hub-desktop',
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    redirect: 'error',
  });
}

// Project switches, window focus and job completion can all request the same account at once.
export function fetchClaudeQuota(force = false): Promise<AgentQuota> {
  const signal = grant?.signal;
  if (!signal) return Promise.resolve(disabledClaudeQuota());
  if (pending) return pending;
  if (cooldown && Date.now() < cooldown.until) return Promise.resolve(cooldown.quota);
  if (!force && resultCache && Date.now() - resultCache.at < CACHE_MS) return Promise.resolve(resultCache.value);
  pending = readUsage(signal).then(value => signal.aborted ? disabledClaudeQuota() : value).finally(() => {
    if (!signal.aborted) pending = undefined;
  });
  return pending;
}

function unavailable(note: string) {
  resultCache = undefined;
  tokenCache = undefined;
  const quota = fail(note);
  cooldown = { quota, until: Date.now() + 60_000 };
  return quota;
}
async function readUsage(signal: AbortSignal): Promise<AgentQuota> {
  const creds = await getCreds(false, signal);
  if (signal.aborted) return disabledClaudeQuota();
  if (!creds) return unavailable('未登录 Claude Code');
  if (isExpired(creds)) return unavailable('登录已过期，运行一次 claude 即可');

  let res: Response;
  try {
    res = await request(creds.accessToken, signal);
    if (signal.aborted) return disabledClaudeQuota();
    if (res.status === 401) {
      resultCache = undefined;
      tokenCache = undefined;
      // Claude Code may have rotated the token since we cached it.
      const fresh = await getCreds(true, signal);
      if (signal.aborted) return disabledClaudeQuota();
      if (fresh && fresh.accessToken !== creds.accessToken) res = await request(fresh.accessToken, signal);
      if (signal.aborted) return disabledClaudeQuota();
    }
  } catch {
    return stale('网络错误');
  }

  if (res.status === 401) return unavailable('登录已过期，运行一次 claude 即可');
  if (res.status === 429) {
    const retry = res.headers.get('retry-after') ?? '';
    const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    const until = Date.now() + Math.min(3_600_000, Math.max(60_000, Number.isFinite(delay) ? delay : 0));
    const quota = resultCache?.value.available
      ? { ...resultCache.value, note: '限流中 · 上次结果' }
      : fail('查询受限，稍后自动重试');
    cooldown = { until, quota };
    return quota;
  }
  if (!res.ok) return stale(`读取失败 (${res.status})`);

  let data: UsageResponse;
  try {
    data = (await res.json()) as UsageResponse;
  } catch {
    return fail('返回格式无法识别');
  }

  if (signal.aborted) return disabledClaudeQuota();
  if (!data || typeof data !== 'object') return fail('返回格式无法识别');
  const buckets = [
    bucket('claude-5h', '5h', '5h', data.five_hour),
    bucket('claude-weekly', '周', 'weekly', data.seven_day ?? data.seven_day_oauth_apps),
    bucket('claude-weekly-opus', 'Opus 周', 'other', data.seven_day_opus),
    bucket('claude-weekly-sonnet', 'Sonnet 周', 'other', data.seven_day_sonnet),
  ].filter((b): b is QuotaBucket => !!b);

  const value: AgentQuota = {
    id: 'claude',
    supported: true,
    available: buckets.length > 0,
    buckets,
    note: buckets.length ? undefined : '暂无额度数据（API key 登录不显示）',
  };
  resultCache = { at: Date.now(), value };
  return value;
}
