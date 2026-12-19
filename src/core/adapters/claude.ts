import { dirname } from 'node:path';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type ClaudeConfig = HubConfig['agents']['claude'];

interface ClaudeJson {
  result?: string;
  is_error?: boolean;
  session_id?: string;
  total_cost_usd?: number;
  structured_output?: unknown;
  subtype?: string;
}

interface ClaudeAuthStatus {
  loggedIn?: boolean;
  authMethod?: string;
  subscriptionType?: string;
  planTier?: string;
}

/** Claude Code, driven with `claude -p … --output-format json`. */
export class ClaudeAdapter extends CliAdapter {
  readonly id = 'claude' as const;
  readonly name = 'Claude Code';
  readonly strengths = '前端、UI 与视觉审美、交互设计、复杂推理、代码审查与整合';
  readonly installCommand = 'curl -fsSL https://claude.ai/install.sh | bash';

  constructor(private readonly cfg: ClaudeConfig) {
    super(cfg.bin);
  }

  loginCommand() {
    return {
      cmd: this.bin,
      args: ['auth', 'login'],
      hint: '会直接启动 Claude 官方登录流程（打开浏览器授权）。完成后回到这里会自动刷新状态。',
    };
  }

  protected override async checkAuth(): Promise<{ auth: AuthState; detail?: string }> {
    const r = await runCommand(this.bin, ['auth', 'status'], { timeoutMs: 20_000 });
    if (r.spawnError) return { auth: 'unknown' };
    const json = extractJson(r.stdout) as ClaudeAuthStatus | undefined;
    if (json && typeof json === 'object' && typeof json.loggedIn === 'boolean') {
      if (json.loggedIn) {
        const tier = json.subscriptionType ?? json.planTier;
        const label = [json.authMethod, tier].filter(Boolean).join(' · ');
        return { auth: 'ok', detail: label ? `已登录（${label}）` : '已登录' };
      }
      return { auth: 'missing', detail: '尚未登录，请运行 claude auth login' };
    }
    return { auth: 'unknown' };
  }

  buildArgs(prompt: string, opts: AgentRunOptions): string[] {
    if (opts.images?.length)
      prompt += `\n本轮图片请逐一用 Read 读取，若不可用请明确说明，不得虚构内容。\n${opts.images.join('\n')}`;
    const args = ['-p', prompt, '--output-format', 'json'];
    if (opts.mode === 'worker') {
      args.push('--permission-mode', this.cfg.workerPermissionMode);
      if (this.cfg.allowedTools.length) args.push('--allowedTools', this.cfg.allowedTools.join(','));
    } else {
      // Reads are allowed; anything that would need approval (edits, commands) is denied.
      args.push('--permission-mode', 'dontAsk');
    }
    if (this.cfg.model) args.push('--model', this.cfg.model);
    if (this.cfg.effort) args.push('--effort', this.cfg.effort);
    if (opts.schema) args.push('--json-schema', JSON.stringify(opts.schema));
    if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
    if (opts.resumeId) args.push('--resume', opts.resumeId);
    for (const dir of new Set(opts.images?.map((image) => dirname(image))))
      if (dir !== opts.cwd) args.push('--add-dir', dir);
    if (!opts.isolatedMedia) args.push(...this.cfg.extraArgs);
    return args;
  }

  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const exec = await runCommand(this.bin, this.buildArgs(prompt, opts), {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      onOutput: opts.onOutput,
    });
    const base = { exitCode: exec.exitCode, durationMs: exec.durationMs, stdout: exec.stdout, stderr: exec.stderr };
    const json = extractJson(exec.stdout) as ClaudeJson | undefined;

    if (!json || typeof json !== 'object' || (typeof json.result !== 'string' && !json.structured_output)) {
      return { ...base, ok: false, text: exec.stdout.trim(), error: exec.exitCode === 0 && !exec.aborted && !exec.timedOut ? 'Claude 返回格式异常' : this.failure(exec, 'Claude 没有返回结果') };
    }
    const text = typeof json.result === 'string' ? json.result : '';
    const ok = exec.exitCode === 0 && Boolean(text.trim() || json.structured_output) && !json.is_error && !exec.timedOut && !exec.aborted;
    return {
      ...base,
      ok,
      text,
      structured: json.structured_output,
      sessionId: json.session_id,
      costUsd: json.total_cost_usd,
      error: ok ? undefined : exec.timedOut || exec.aborted ? this.failure(exec, '') : text || this.failure(exec, 'Claude 运行失败'),
    };
  }
}
