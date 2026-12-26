import { parseAntigravity, planning, planningHint } from './antigravity.js';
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
  status?: string;
  error?: unknown;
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
    const system = planning(opts) ? [opts.systemPrompt, planningHint].filter(Boolean).join('\n\n') : opts.systemPrompt;
    const full = system ? `${system}\n\n---\n\n${prompt}` : prompt;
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
    const parsed = parseAntigravity(exec.stdout, opts);
    const { tokens, tokenUsage } = parsed;
    const result = { ...base, tokens, tokenUsage };
    const lead = planning(opts);
    const prefix = lead ? 'Gemini 未能生成有效计划。' : 'Antigravity 未能完成请求。';
    if (exec.aborted || exec.timedOut || exec.spawnError)
      return { ...result, ok: false, text: '', error: this.failure(exec, '') };
    if (parsed.denied && (lead || parsed.invalid))
      return {
        ...result, ok: false, text: '', errorKind: 'denied',
        stderr: '',
        error: prefix + '非交互模式下工具请求被拒绝。' + (lead ? '请补充必要材料，或将需要授权的操作留到执行阶段。' : '请核对本次操作权限。'),
      };
    if (exec.exitCode !== 0 || parsed.failed) {
      const reason = parsed.error || this.failure({ ...exec, stdout: '' }, 'Antigravity 运行失败');
      return { ...result, ok: false, text: '', error: reason };
    }
    if (parsed.invalid)
      return {
        ...result, ok: false, text: '', errorKind: 'service', stderr: '',
        error: prefix + (opts.schema ? '原生客户端没有返回可核对的完整结构。' : '原生客户端未返回正文或返回格式异常。'),
      };
    return { ...result, ok: true, text: parsed.text, structured: parsed.structured, sessionId: parsed.sessionId };
  }
}
