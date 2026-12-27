import { imageJob, withImage } from '../nativeMedia/index.js';
import { parseAntigravity, planning, planningHint, sessionId } from './antigravity.js';
import { isQuotaOrRateLimitError } from '../quota.js';
import { workerAccess } from '../permissions.js';
import { PROVIDERS } from '../registry.js';
import { nativeInputs, runWithReferences } from '../references/native.js';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type GeminiConfig = HubConfig['agents']['gemini'];

interface AgyAuth {
  status?: string;
  error?: unknown;
}

// CLI errors can contain raw commands, file content or private IDs. Project
// failures to stable categories before Lead or assistance can act on them.
function planningFailure(detail: string): Pick<AgentRunResult, 'error' | 'errorKind'> {
  if (isQuotaOrRateLimitError(detail) || /^(?:429|RESOURCE_EXHAUSTED)\b/i.test(detail))
    return { errorKind: 'rate-limit', error: 'Gemini 额度不足或达到速率限制。' };
  if (/not logged|login required|sign in|unauthori[sz]ed|\b401\b|authentication failed/i.test(detail))
    return { errorKind: 'auth', error: 'Gemini 登录已失效，请先登录。' };
  if (/permission denied|approval required|non[- ]interactive|forbidden|\b403\b/i.test(detail))
    return { errorKind: 'denied', error: 'Gemini 未能生成有效计划。工具请求被拒绝，请核对授权范围。' };
  const problems: [RegExp, string][] = [
    [
      /no conversation found|unknown session|session (?:not found|has expired)|invalid session id/i,
      '原生会话不可用，已停止续接。',
    ],
    [/timed? ?out|deadline exceeded/i, '请求超时。'],
    [/cancelled|canceled|interrupt|abort/i, '原生客户端已中止本轮。'],
    [/max_tokens|length|context limit/i, '输出或上下文达到上限。'],
    [/network|connection|ECONN|ENOTFOUND|fetch failed/i, '网络连接失败。'],
    [/schema|invalid json/i, '原生客户端未能按指定结构输出。'],
    [/unknown (flag|option)|unsupported|invalid model/i, '请核对客户端版本和模型设置。'],
  ];
  const problem = problems.find(([pattern]) => pattern.test(detail))?.[1] ?? '原生客户端报告执行失败。';
  return { errorKind: 'service', error: 'Gemini 未能生成有效计划。' + problem };
}

/** Gemini through the Antigravity CLI, driven with `agy -p … --output-format json`. */
export class GeminiAdapter extends CliAdapter {
  readonly id = 'gemini' as const;
  readonly name = PROVIDERS[this.id].name;
  readonly strengths = PROVIDERS[this.id].strengths;
  readonly installCommand =
    process.platform === 'win32'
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
    if (
      match &&
      Number(match[1]) === 1 &&
      (Number(match[2]) > 6 || (Number(match[2]) === 6 && Number(match[3]) >= 3))
    ) {
      const status = await runCommand(this.bin, ['login', '--status'], { timeoutMs: 10000 });
      if (!status.spawnError && !status.timedOut && !status.aborted) {
        if (status.exitCode === 0) return { auth: 'ok', detail: '已登录' };
        if (status.exitCode === 1) return { auth: 'missing', detail: '请登录 Google 账号。' };
      }
      return { auth: 'unknown' };
    }
    const r = await runCommand(this.bin, ['usage', '--json'], { timeoutMs: 20_000 });
    if (r.spawnError) return { auth: 'unknown' };
    const json = extractJson(r.stdout) as AgyAuth | undefined;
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
    const { suffix, directories } = nativeInputs(this.id, opts, prompt);
    prompt += suffix;
    const system = planning(opts) ? [opts.systemPrompt, planningHint].filter(Boolean).join('\n\n') : opts.systemPrompt;
    const full = system ? `${system}\n\n---\n\n${prompt}` : prompt;
    const args = ['-p', full, '--output-format', imageJob(opts) ? 'stream-json' : 'json'];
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
    for (const dir of directories)
      if (dir !== opts.cwd) args.push('--add-dir', dir);
    if (opts.mode === 'worker' && !opts.isolatedMedia && !workerAccess(opts)) args.push(...this.cfg.extraArgs);
    return args;
  }

  run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    return runWithReferences(this.id, opts, (options) =>
      withImage(this.id, options, (bound) => this.invoke(prompt, bound)),
    );
  }

  private async invoke(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    if (opts.signal?.aborted || (opts.resumeId !== undefined && !sessionId(opts.resumeId)))
      return {
        ok: false,
        dispatched: false,
        text: '',
        error: opts.signal?.aborted ? '已取消' : '无法核对 Gemini 原生会话，未发送请求。',
        exitCode: null,
        durationMs: 0,
        stdout: '',
        stderr: '',
      };
    const media = imageJob(opts);
    const exec = await runCommand(this.bin, this.buildArgs(prompt, opts), {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      onProcess: opts.onProcess,
      onOutput: media ? (chunk, stream) => media.observe(chunk, stream) : opts.onOutput,
      maxOutputChars: media ? 2_000_000 : undefined,
    });
    const parsed = parseAntigravity(exec.stdout, opts);
    const lead = planning(opts);
    const result = {
      exitCode: exec.exitCode,
      durationMs: exec.durationMs,
      tokens: parsed.tokens,
      tokenUsage: parsed.tokenUsage,
      stdout: lead ? '' : exec.stdout,
      stderr: lead ? '' : exec.stderr,
    };
    const failed = { ...result, ok: false, text: '' };
    if (exec.aborted || exec.timedOut || exec.spawnError) {
      if (lead && exec.spawnError)
        return { ...failed, dispatched: false, error: 'Gemini 原生客户端未能启动，请检查安装和路径。' };
      return { ...failed, error: this.failure(exec, '') };
    }
    if (parsed.denied && (lead || parsed.problem))
      return {
        ...failed,
        errorKind: 'denied',
        error: lead
          ? 'Gemini 未能生成有效计划。非交互模式下工具请求被拒绝。请补充必要材料，或将需要授权的操作留到执行阶段。'
          : 'Antigravity 工具请求被拒绝，请核对本次操作权限。',
      };
    if (exec.exitCode !== 0 || parsed.error) {
      const reason =
        parsed.error && !/^(?:error|failed)$/i.test(parsed.error)
          ? parsed.error
          : this.failure({ ...exec, stdout: '' }, 'Antigravity 运行失败');
      if (lead) return { ...failed, ...planningFailure(reason) };
      return { ...failed, error: reason };
    }
    if (parsed.problem)
      return {
        ...failed,
        errorKind: lead ? 'service' : undefined,
        error: (lead ? 'Gemini 未能生成有效计划。' : 'Antigravity 返回格式异常。') + parsed.problem,
      };
    return { ...result, ok: true, text: parsed.text, structured: parsed.structured, sessionId: parsed.sessionId };
  }
}
