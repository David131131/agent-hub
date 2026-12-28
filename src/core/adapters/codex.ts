import { pageArgs } from '../validation916/mcp.js';
import { imageJob, withImage } from '../nativeMedia/index.js';
import { runWithReferences } from '../references/native.js';
import { runAppServer } from '../workSessions/native/appServer.js';
import { codexReceipt, isCodexWork, steeringListener } from '../workSessions/native/codex.js';
import { execUsage, isCodexConsultation } from '../workSessions/native/codexUsage.js';
import { codexEvents } from './usage.js';
import { workerAccess } from '../permissions.js';
import { PROVIDERS } from '../registry.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { electronGuiScripts } from '../verification.js';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type CodexConfig = HubConfig['agents']['codex'];

// Only the sandboxed worker inherits this npm guard. Do not edit the project or
// change the shell used by the user's own terminal and approved delivery checks.
export function guiGuard(cwd: string, dir: string, platform = process.platform) {
  const names = electronGuiScripts(cwd, platform);
  if (!names.length || process.env.npm_config_script_shell || process.env.NPM_CONFIG_SCRIPT_SHELL) return;
  // Preserve project/user shell overrides. No credentials from npm config are forwarded.
  for (const file of [
    join(cwd, '.npmrc'),
    process.env.NPM_CONFIG_USERCONFIG || process.env.npm_config_userconfig || join(homedir(), '.npmrc'),
  ]) {
    if (!existsSync(file)) continue;
    try {
      if (/^\s*script-shell\s*=/im.test(readFileSync(file, 'utf8'))) return;
    } catch {
      return;
    }
  }
  const shell = join(dir, 'npm-worker-sh');
  // Script names are restricted to alphanumerics, underscore, colon, dot and dash.
  // Re-check the package as well so similarly named scripts in dependencies still run.
  writeFileSync(
    shell,
    `#!/bin/sh
if [ "$npm_package_json" -ef "$AGENT_HUB_GUI_PACKAGE" ] && [ "$ELECTRON_RUN_AS_NODE" != "1" ]; then
  case "$npm_lifecycle_event/$npm_lifecycle_script" in
    ${names.map((name) => name + '/*').join('|')}|*/"electron ."*)
      printf '%s\\n' 'Agent Hub: Electron GUI check deferred. Use non-GUI tests and report the pending desktop check.' >&2
      mkdir "$AGENT_HUB_GUI_NOTICE" 2>/dev/null || true
      exit 78 ;;
  esac
fi
exec /bin/sh "$@"
`,
    { mode: 0o700, flag: 'wx' },
  );
  return {
    ...process.env,
    npm_config_script_shell: shell,
    AGENT_HUB_GUI_PACKAGE: join(cwd, 'package.json'),
    AGENT_HUB_GUI_NOTICE: join(dir, 'gui-deferred'),
  };
}

/** OpenAI Codex, driven with `codex exec`. The final message is read from `-o <file>`. */
export class CodexAdapter extends CliAdapter {
  readonly id = 'codex' as const;
  readonly name = PROVIDERS[this.id].name;
  readonly strengths = PROVIDERS[this.id].strengths;
  readonly installCommand =
    process.platform === 'win32' ? "npm.cmd install -g '@openai/codex'" : 'npm install -g @openai/codex';

  constructor(private readonly cfg: CodexConfig) {
    super(cfg.bin);
  }

  loginCommand() {
    return {
      cmd: this.bin,
      args: ['login'],
      hint: '会打开浏览器，选择“用 ChatGPT 登录”，登录后回到这里。',
    };
  }

  protected override async checkAuth(): Promise<{ auth: AuthState; detail?: string }> {
    const r = await runCommand(this.bin, ['login', 'status'], { timeoutMs: 20_000 });
    const out = `${r.stdout}\n${r.stderr}`.trim();
    if (r.spawnError) return { auth: 'unknown' };
    if (/not logged in|login required|no credentials/i.test(out))
      return { auth: 'missing', detail: out.split('\n')[0] };
    if (r.exitCode === 0 && /logged in/i.test(out)) return { auth: 'ok', detail: out.split('\n')[0] };
    return { auth: 'unknown', detail: out.split('\n')[0] };
  }

  private sandbox(opts: AgentRunOptions) {
    if (opts.mode !== 'worker') return 'read-only';
    if (opts.isolatedMedia) return 'workspace-write';
    if (workerAccess(opts) === 'full') return 'danger-full-access';
    if (workerAccess(opts) === 'auto' && this.cfg.workerSandbox !== 'read-only') return 'workspace-write';
    return this.cfg.workerSandbox;
  }

  buildArgs(prompt: string, opts: AgentRunOptions, files: { lastMessage: string; schema?: string }): string[] {
    if (opts.referenceFiles?.length) throw Error('Codex 不支持此类附件原件。');
    const args = ['exec', '--skip-git-repo-check', '--json', '--sandbox', this.sandbox(opts), '-o', files.lastMessage];
    if (this.cfg.model) args.push('--model', this.cfg.model);
    if (this.cfg.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(this.cfg.effort)}`);
    if (files.schema) args.push('--output-schema', files.schema);
    if (opts.mode === 'worker' && !opts.isolatedMedia && !workerAccess(opts)) args.push(...this.cfg.extraArgs);
    if (isCodexWork(opts) && !steeringListener(opts)) args.push(...pageArgs(opts));
    if ((isCodexWork(opts) || isCodexConsultation(opts)) && opts.resumeId) args.push('resume', opts.resumeId);
    for (const image of opts.images ?? []) args.push('--image', image);
    args.push('--');
    // codex exec has no system-prompt flag; put extra instructions in front of the task.
    args.push(opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${prompt}` : prompt);
    return args;
  }

  run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    return runWithReferences(this.id, opts, (options) =>
      withImage(this.id, options, (bound) => this.invoke(prompt, bound)),
    );
  }

  private async invoke(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const consultation = isCodexConsultation(opts);
    if (
      opts.mode === 'readonly' &&
      opts.usageTag?.kind === 'consultation' &&
      opts.resumeId !== undefined &&
      !consultation
    ) {
      // A wrapper that strips private options must not start a replacement thread.
      return {
        ok: false,
        dispatched: false,
        text: '',
        stdout: '',
        stderr: '',
        durationMs: 0,
        exitCode: null,
        error: 'Codex 原生会话绑定已失效，未派发咨询。',
      };
    }
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-codex-'));
    const files = { lastMessage: join(dir, 'last-message.txt'), schema: undefined as string | undefined };
    try {
      if (opts.schema) {
        files.schema = join(dir, 'schema.json');
        writeFileSync(files.schema, JSON.stringify(opts.schema));
      }
      const env =
        opts.mode === 'worker' && !opts.isolatedMedia && this.sandbox(opts) !== 'danger-full-access'
          ? guiGuard(opts.cwd, dir)
          : undefined;
      const onSteer = steeringListener(opts);
      if (onSteer) {
        const result = await runAppServer({
          bin: this.bin,
          model: this.cfg.model,
          effort: this.cfg.effort,
          sandbox: this.sandbox(opts),
          env,
          opts,
          onSteer,
          prompt: opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${prompt}` : prompt,
        });
        return { ...result, guiDeferred: env && existsSync(env.AGENT_HUB_GUI_NOTICE) };
      }
      const args = this.buildArgs(prompt, opts, files);
      // Windows limits the entire command line to 32K UTF-16 characters.
      const input = process.platform === 'win32' ? args.splice(-1, 1, '-')[0] : undefined;
      const receipt = isCodexWork(opts) || consultation ? codexReceipt(opts.resumeId, consultation) : undefined;
      const media = imageJob(opts);
      const stream = codexEvents(opts.onOutput, receipt?.observe, opts);
      const exec = await runCommand(this.bin, args, {
        input,
        env,
        cwd: opts.cwd,
        timeoutMs: opts.timeoutMs,
        signal:
          receipt && opts.signal ? AbortSignal.any([opts.signal, receipt.signal]) : (receipt?.signal ?? opts.signal),
        maxOutputChars: 2_000_000,
        onProcess: opts.onProcess,
        onOutput: media ? (chunk, source) => {
          media.observe(chunk, source);
          stream.push(chunk, source);
        } : stream.push,
      });
      let text = '';
      try {
        text = readFileSync(files.lastMessage, 'utf8').trim();
      } catch {
        /* some CLI versions only print the answer */
      }
      const result = stream.finish();
      if (!text) text = result.events ? result.answer.trim() : exec.stdout.trim();
      if (result.events) exec.stdout = result.error || result.answer;
      const structured = opts.schema && text ? extractJson(text) : undefined;
      const succeeded = exec.exitCode === 0 && !exec.timedOut && !exec.aborted;
      const sessionId = receipt?.sessionId();
      const mismatch =
        receipt &&
        (receipt.signal.aborted ||
          (succeeded && (receipt.contradicted() || (opts.resumeId && sessionId !== opts.resumeId))));
      const ok = succeeded && !mismatch && !!text && (!opts.schema || !!structured);
      const error = mismatch
        ? consultation
          ? 'Codex 未能核对原生会话或结束状态，没有自动重试。'
          : 'Codex 未能核对原生线程或结束状态，已停止本次执行。'
        : succeeded
          ? 'Codex 返回格式异常或内容为空'
          : this.failure(exec, 'Codex 运行失败');
      return {
        ok,
        ...(ok && sessionId ? { sessionId } : {}),
        ...execUsage(opts, ok ? sessionId : undefined, { tokens: result.tokens, tokenUsage: result.tokenUsage }),
        guiDeferred: env && existsSync(env.AGENT_HUB_GUI_NOTICE),
        text,
        structured,
        exitCode: exec.exitCode,
        durationMs: exec.durationMs,
        stdout: exec.stdout,
        stderr: exec.stderr,
        error: ok
          ? undefined
          : /invalid_json_schema|invalid schema for response_format/i.test(error)
            ? 'Codex 未接受计划格式，请检查结构化输出字段。'
            : error,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
