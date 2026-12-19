import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult } from '../types.js';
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
      args: [],
      hint: '会打开 Claude Code。在里面输入 /login，按提示用你的 Claude 账号登录，完成后输入 /exit 回来。',
    };
  }

  buildArgs(prompt: string, opts: AgentRunOptions): string[] {
    const args = ['-p', prompt, '--output-format', 'json'];
    if (opts.mode === 'worker') {
      args.push('--permission-mode', this.cfg.workerPermissionMode);
      if (this.cfg.allowedTools.length) args.push('--allowedTools', this.cfg.allowedTools.join(','));
    } else {
      // Reads are allowed; anything that would need approval (edits, commands) is denied.
      args.push('--permission-mode', 'dontAsk');
    }
    if (this.cfg.model) args.push('--model', this.cfg.model);
    if (opts.schema) args.push('--json-schema', JSON.stringify(opts.schema));
    if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
    if (opts.resumeId) args.push('--resume', opts.resumeId);
    args.push(...this.cfg.extraArgs);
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

    if (!json || typeof json !== 'object') {
      return { ...base, ok: false, text: exec.stdout.trim(), error: this.failure(exec, 'Claude 没有返回结果') };
    }
    const text = json.result ?? '';
    const ok = exec.exitCode === 0 && !json.is_error && !exec.timedOut && !exec.aborted;
    return {
      ...base,
      ok,
      text,
      structured: json.structured_output,
      sessionId: json.session_id,
      costUsd: json.total_cost_usd,
      error: ok ? undefined : text || this.failure(exec, 'Claude 运行失败'),
    };
  }
}
