import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import type { HubConfig } from '../config.js';
import type { AgentRunOptions, AgentRunResult, AuthState } from '../types.js';
import { CliAdapter } from './base.js';

type CodexConfig = HubConfig['agents']['codex'];

/** OpenAI Codex, driven with `codex exec`. The final message is read from `-o <file>`. */
export class CodexAdapter extends CliAdapter {
  readonly id = 'codex' as const;
  readonly name = 'Codex';
  readonly strengths = '后端、API、数据库、脚本与自动化、测试、数据处理、部署配置';
  readonly installCommand = 'npm install -g @openai/codex';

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
    if (r.exitCode === 0 && /logged in/i.test(out)) return { auth: 'ok', detail: out.split('\n')[0] };
    if (/not logged in|login required|no credentials/i.test(out)) return { auth: 'missing', detail: out.split('\n')[0] };
    return { auth: r.exitCode === 0 ? 'ok' : 'unknown', detail: out.split('\n')[0] };
  }

  buildArgs(prompt: string, opts: AgentRunOptions, files: { lastMessage: string; schema?: string }): string[] {
    const args = [
      'exec',
      '--skip-git-repo-check',
      '--sandbox',
      opts.mode === 'worker' ? this.cfg.workerSandbox : 'read-only',
      '-o',
      files.lastMessage,
    ];
    if (this.cfg.model) args.push('--model', this.cfg.model);
    if (this.cfg.effort) args.push('-c', `model_reasoning_effort=${this.cfg.effort}`);
    if (files.schema) args.push('--output-schema', files.schema);
    args.push(...this.cfg.extraArgs);
    // codex exec has no system-prompt flag; put extra instructions in front of the task.
    args.push(opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${prompt}` : prompt);
    return args;
  }

  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-codex-'));
    const files = { lastMessage: join(dir, 'last-message.txt'), schema: undefined as string | undefined };
    if (opts.schema) {
      files.schema = join(dir, 'schema.json');
      writeFileSync(files.schema, JSON.stringify(opts.schema));
    }
    try {
      const exec = await runCommand(this.bin, this.buildArgs(prompt, opts, files), {
        cwd: opts.cwd,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
        onOutput: opts.onOutput,
      });
      let text = '';
      try {
        text = readFileSync(files.lastMessage, 'utf8').trim();
      } catch {
        text = exec.stdout.trim();
      }
      const ok = exec.exitCode === 0 && !exec.timedOut && !exec.aborted;
      return {
        ok,
        text,
        structured: opts.schema && text ? extractJson(text) : undefined,
        exitCode: exec.exitCode,
        durationMs: exec.durationMs,
        stdout: exec.stdout,
        stderr: exec.stderr,
        error: ok ? undefined : this.failure(exec, 'Codex 运行失败'),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
