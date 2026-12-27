import { reportTool, type ToolAction } from '../toolProgress.js';
import { usageReportFor } from './usage.js';
import { workerAccess } from '../permissions.js';
import { PROVIDERS } from '../registry.js';
import { nativeInputs, runWithReferences } from '../references/native.js';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type ClaudeConfig = HubConfig['agents']['claude'];

interface ClaudeJson {
  usage?: unknown;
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

// Verbose stream events may contain credentials, tool inputs or private reasoning.
// Only forward coarse activity and the public result. Bound incomplete lines and
// resynchronize on the following newline when a tool returns a very large payload.
function workerStream(send: NonNullable<AgentRunOptions['onOutput']>) {
  let pending = '',
    overflow = false,
    result: ClaudeJson | undefined;
  const tools: Record<string, ToolAction> = {
    Read: 'read',
    Grep: 'searchCode',
    Glob: 'find',
    Write: 'write',
    Edit: 'modify',
    Bash: 'command',
    WebFetch: 'fetch',
    WebSearch: 'web',
    TodoWrite: 'plan',
  };
  function line(raw: string) {
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (!event || typeof event !== 'object') return;
    if (event.type === 'result' || (!event.type && typeof event.result === 'string')) {
      result = event;
      if (typeof event.result === 'string' && event.result) send(event.result + '\n', 'stdout');
      return;
    }
    if (event.type === 'system' && event.subtype === 'init') send('Claude 已启动\n', 'stdout');
    if (!Array.isArray(event.message?.content)) return;
    for (const part of event.message.content) {
      if (event.type === 'assistant' && part?.type === 'tool_use' && typeof part.name === 'string') {
        const activity = Object.hasOwn(tools, part.name) ? tools[part.name]! : 'tool';
        reportTool(send, 'Claude', activity);
      }
      if (
        event.type === 'user' &&
        part?.type === 'tool_result' &&
        typeof part.content === 'string' &&
        part.content.includes('Electron.app/Contents/MacOS/Electron exited with signal SIGABRT')
      ) {
        send('Electron.app/Contents/MacOS/Electron exited with signal SIGABRT\n', 'stderr');
      }
    }
  }
  return {
    onOutput(chunk: string, stream: 'stdout' | 'stderr') {
      if (stream === 'stderr') {
        send(chunk, stream);
        return;
      }
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      for (const text of lines) {
        if (!overflow) line(text);
        overflow = false;
      }
      if (pending.length > 16_000_000) {
        pending = '';
        overflow = true;
      }
    },
    finish() {
      if (!overflow && pending) line(pending);
      return result;
    },
  };
}

/** Use streaming output for live workers only. Lead and structured calls retain JSON. */
export class ClaudeAdapter extends CliAdapter {
  readonly id = 'claude' as const;
  readonly name = PROVIDERS[this.id].name;
  readonly strengths = PROVIDERS[this.id].strengths;
  readonly installCommand = process.platform === 'win32'
    ? 'Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression'
    : 'curl -fsSL https://claude.ai/install.sh | bash';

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

  private streams(opts: AgentRunOptions) {
    return (
      opts.mode === 'worker' &&
      !!opts.onOutput &&
      !opts.schema &&
      (!!workerAccess(opts) || !this.cfg.extraArgs.some((v) => v.startsWith('--output-format')))
    );
  }

  buildArgs(prompt: string, opts: AgentRunOptions): string[] {
    const { suffix, directories } = nativeInputs(this.id, opts, prompt);
    prompt += suffix;
    const args = ['-p', prompt, '--output-format', this.streams(opts) ? 'stream-json' : 'json'];
    if (this.streams(opts)) args.push('--verbose');
    const access = workerAccess(opts);
    if (access) {
      args.push('--permission-mode', access === 'full' ? 'bypassPermissions' : 'auto');
    } else if (opts.mode === 'worker' && !opts.isolatedMedia) {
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
    for (const dir of directories)
      if (dir !== opts.cwd) args.push('--add-dir', dir);
    if (opts.mode === 'worker' && !opts.isolatedMedia && !workerAccess(opts)) args.push(...this.cfg.extraArgs);
    return args;
  }

  run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    return runWithReferences(this.id, opts, (options) => this.invoke(prompt, options));
  }

  private async invoke(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const stream = this.streams(opts) ? workerStream(opts.onOutput!) : undefined;
    const args = this.buildArgs(prompt, opts);
    const input = process.platform === 'win32' ? args.splice(1, 1)[0] : undefined;
    const exec = await runCommand(this.bin, args, {
      input,
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      onProcess: opts.onProcess,
      onOutput: stream?.onOutput ?? opts.onOutput,
      maxOutputChars: stream ? 64000 : undefined,
    });
    const json = stream ? stream.finish() : (extractJson(exec.stdout) as ClaudeJson | undefined);
    if (stream) exec.stdout = json ? JSON.stringify(json) : '';
    const base = {
      exitCode: exec.exitCode, durationMs: exec.durationMs, stdout: exec.stdout, stderr: exec.stderr,
      ...usageReportFor(json?.usage, 'claude', opts.resumeId ? 'unknown' : 'turn'),
    };

    if (!json || typeof json !== 'object' || (typeof json.result !== 'string' && !json.structured_output)) {
      return {
        ...base,
        ok: false,
        text: exec.stdout.trim(),
        error:
          exec.exitCode === 0 && !exec.aborted && !exec.timedOut
            ? 'Claude 返回格式异常'
            : this.failure(exec, 'Claude 没有返回结果'),
      };
    }
    const text = typeof json.result === 'string' ? json.result : '';
    const ok =
      exec.exitCode === 0 &&
      Boolean(text.trim() || json.structured_output) &&
      !json.is_error &&
      !exec.timedOut &&
      !exec.aborted;
    return {
      ...base,
      ok,
      text,
      structured: json.structured_output ?? (opts.schema && text ? extractJson(text) : undefined),
      sessionId: json.session_id,
      costUsd: json.total_cost_usd,
      error: ok
        ? undefined
        : exec.timedOut || exec.aborted
          ? this.failure(exec, '')
          : text || this.failure(exec, 'Claude 运行失败'),
    };
  }
}
