import { usageReportFor } from './usage.js';
import { workerAccess } from '../permissions.js';
import { PROVIDERS } from '../registry.js';
import { dirname } from 'node:path';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type GeminiConfig = HubConfig['agents']['gemini'];

interface AgyJson {
  usage?: unknown;
  usageMetadata?: unknown;
  response?: string;
  conversation_id?: string;
  status?: string;
  error?: unknown;
  structured_output?: unknown;
}

/** Gemini through the Antigravity CLI, driven with `agy -p … --output-format json`. */
export class GeminiAdapter extends CliAdapter {
  readonly id = 'gemini' as const;
  readonly name = PROVIDERS[this.id].name;
  readonly strengths = PROVIDERS[this.id].strengths;
  readonly installCommand = process.platform === 'win32'
    ? 'Invoke-RestMethod https://antigravity.google/cli/install.ps1 | Invoke-Expression'
    : 'curl -fsSL https://antigravity.google/cli/install.sh | bash';

  constructor(private readonly cfg: GeminiConfig) {
    super(cfg.bin);
  }

  loginCommand() {
    return {
      cmd: this.bin,
      args: [],
      hint: '会打开 Antigravity CLI。第一次运行会让你用 Google 账号登录，登录后输入 /quit 回来。',
    };
  }

  protected override async checkAuth(version?: string): Promise<{ auth: AuthState; detail?: string }> {
    // Only use the non-interactive status command on versions known to support it.
    // Older CLIs may enter an interactive sign-in flow when given unknown flags.
    const match = version?.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
    if (match && Number(match[1]) === 1 && (Number(match[2]) > 6 ||
        (Number(match[2]) === 6 && Number(match[3]) >= 3))) {
      const status = await runCommand(this.bin, ['login', '--status'], { timeoutMs: 10000 });
      if (!status.spawnError && !status.timedOut && !status.aborted) {
        if (status.exitCode === 0) return { auth: 'ok', detail: '已登录' };
        if (status.exitCode === 1) return { auth: 'missing', detail: '请登录 Google 账号。' };
      }
      return { auth: 'unknown' };
    }
    const r = await runCommand(this.bin, ['usage', '--json'], { timeoutMs: 20_000 });
    if (r.spawnError) return { auth: 'unknown' };
    const json = extractJson(r.stdout) as AgyJson | undefined;
    if (json && typeof json === 'object') {
      if (json.status && /^success$/i.test(json.status) && !json.error) {
        return { auth: 'ok', detail: '已登录（可读取实时额度）' };
      }
      const msg = typeof json.error === 'string' ? json.error : `${r.stderr}\n${r.stdout}`;
      if (/not logged in|login|sign in|unauth|credential/i.test(msg)) {
        return { auth: 'missing', detail: '尚未登录，请运行 agy login' };
      }
    }
    return { auth: 'unknown' };
  }

  buildArgs(prompt: string, opts: AgentRunOptions): string[] {
    if (opts.images?.length)
      prompt += `\n本轮图片请逐一用 read_file 读取，若不可用请明确说明，不得虚构内容。\n${opts.images.join('\n')}`;
    const full = opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${prompt}` : prompt;
    const args = ['-p', full, '--output-format', 'json'];
    if (opts.mode !== 'worker' || opts.isolatedMedia)
      args.push('--sandbox', '--disable-slash-commands', '--mode', opts.mode === 'worker' ? 'accept-edits' : 'plan');
    else if (workerAccess(opts) === 'full') args.push('--dangerously-skip-permissions', '--disable-slash-commands');
    else if (workerAccess(opts) === 'auto') args.push('--sandbox', '--mode', 'auto', '--disable-slash-commands');
    else args.push(...this.cfg.workerArgs);
    if (this.cfg.model) {
      // agy model IDs may encode effort (e.g. "gemini-helium-high"); avoid conflicting --effort flags.
      const hasSuffix = /-(none|low|medium|high|xhigh|max)$/i.test(this.cfg.model);
      if (hasSuffix && this.cfg.effort && /^(none|low|medium|high|xhigh|max)$/i.test(this.cfg.effort)) {
        args.push(
          '--model',
          this.cfg.model.replace(/-(none|low|medium|high|xhigh|max)$/i, `-${this.cfg.effort.toLowerCase()}`),
        );
      } else {
        args.push('--model', this.cfg.model);
        if (this.cfg.effort && !hasSuffix) args.push('--effort', this.cfg.effort);
      }
    } else if (this.cfg.effort) {
      args.push('--effort', this.cfg.effort);
    }
    if (opts.schema) args.push('--json-schema', JSON.stringify(opts.schema));
    if (opts.resumeId) args.push('--conversation', opts.resumeId);
    for (const dir of new Set(opts.images?.map((image) => dirname(image))))
      if (dir !== opts.cwd) args.push('--add-dir', dir);
    if (opts.mode === 'worker' && !opts.isolatedMedia && !workerAccess(opts)) args.push(...this.cfg.extraArgs);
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
    const json = extractJson(exec.stdout) as AgyJson | undefined;
    if (!json || typeof json !== 'object') {
      return { ...base, ok: false, text: exec.stdout.trim(), error: this.failure(exec, 'Antigravity 没有返回结果') };
    }
    const text = typeof json.response === 'string' ? json.response : '';
    // agy has no trusted per-thread baseline. Preserve a resumed raw report
    // without asserting whether it includes previous turns.
    const usage = usageReportFor(json.usage, 'gemini', opts.resumeId ? 'unknown' : 'turn');
    const statusOk = !json.status || /^success$/i.test(json.status);
    const ok =
      exec.exitCode === 0 &&
      Boolean(text.trim() || json.structured_output) &&
      statusOk &&
      !json.error &&
      !exec.timedOut &&
      !exec.aborted;
    const errText = typeof json.error === 'string' ? json.error : json.error ? JSON.stringify(json.error) : undefined;
    return {
      ...base,
      ok,
      text,
      structured: json.structured_output ?? (opts.schema && text ? extractJson(text) : undefined),
      sessionId: json.conversation_id,
      ...(usage.tokenUsage ? usage : usageReportFor(json.usageMetadata, 'gemini', 'request')),
      error: ok
        ? undefined
        : exec.timedOut || exec.aborted
          ? this.failure(exec, '')
          : (errText ??
            (exec.exitCode === 0 && !text ? 'Antigravity 返回格式异常' : this.failure(exec, 'Antigravity 运行失败'))),
    };
  }
}
