import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireConnection } from '../providerAccess.js';
import { isQuotaOrRateLimitError } from '../quota.js';
import { runCommand, type ExecResult } from '../exec.js';
import type { AgentId, AgentRunOptions, AgentRunResult, AgentStatus, AuthState, CommandSpec } from '../types.js';

export interface AgentAdapter {
  readonly id: AgentId;
  readonly name: string;
  /** One line on what this agent is good at; shown to the lead when it plans. */
  readonly strengths: string;
  /** Shell command that installs the CLI (shown to the user, run only on request). */
  readonly installCommand: string;
  /** Interactive command that signs in, plus a hint shown before it runs. */
  loginCommand(): CommandSpec & { hint: string };
  detect(opts?: { ping?: boolean }): Promise<AgentStatus>;
  run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult>;
}

export abstract class CliAdapter implements AgentAdapter {
  abstract readonly id: AgentId;
  abstract readonly name: string;
  abstract readonly strengths: string;
  abstract readonly installCommand: string;
  abstract loginCommand(): CommandSpec & { hint: string };
  abstract run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult>;

  constructor(protected readonly bin: string) {}

  /** Cheap, non-interactive sign-in check, when the CLI has one. */
  protected async checkAuth(_version?: string): Promise<{ auth: AuthState; detail?: string }> {
    return { auth: 'unknown' };
  }

  async detect(opts: { ping?: boolean } = {}): Promise<AgentStatus> {
    const v = await runCommand(this.bin, ['--version'], { timeoutMs: 20_000 });
    if (v.spawnError || v.exitCode !== 0) {
      return {
        id: this.id,
        name: this.name,
        installed: false,
        auth: 'unknown',
        detail: v.spawnError ?? (v.stderr.trim() || `exit ${v.exitCode}`),
      };
    }
    const version = (v.stdout.trim() || v.stderr.trim()).split('\n')[0];
    let { auth, detail } = await this.checkAuth(version);
    if (opts.ping) {
      // Never load project instructions or attach a work session for a connection test.
      const cwd = await mkdtemp(join(tmpdir(), 'agent-hub-ping-'));
      try {
        requireConnection(this.id);
        const r = await this.run('Reply with exactly the word OK and nothing else.', {
          cwd, mode: 'readonly', timeoutMs: 120_000,
        });
        auth = r.ok ? 'ok' : 'missing';
        detail = r.ok ? '测试调用成功' : (r.error ?? '测试调用失败');
      } finally {
        await rm(cwd, { recursive: true, force: true, maxRetries: 2 });
      }
    }
    return { id: this.id, name: this.name, installed: true, version, auth, detail };
  }

  protected failure(exec: ExecResult, fallback: string): string {
    if (exec.spawnError) return exec.spawnError;
    if (exec.timedOut) return '超时，已停止';
    if (exec.aborted) return '已取消';
    const output = [exec.stderr, exec.stdout].filter(Boolean).map((s) => s.trim().split('\n'));
    const quota = output.flat().find((line) => isQuotaOrRateLimitError(line));
    if (quota) return quota.slice(0, 800);
    const tail = output
      .map((lines) => lines.slice(-8).join('\n'))
      .join('\n')
      .trim()
      .slice(-2400);
    if (/not logged in|login required|unauthorized|invalid.*token|authentication failed|\b401\b/i.test(tail))
      return '登录已失效，请重新登录。' + tail;
    if (/ENOTFOUND|ECONNRESET|connection refused|network error|fetch failed/i.test(tail))
      return '网络连接失败。' + tail;
    return tail || (exec.exitCode === null ? '进程意外退出' : fallback + ' (exit ' + exec.exitCode + ')');
  }
}
