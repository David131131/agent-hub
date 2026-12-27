import { runWithReferences } from '../references/native.js';
import { reportTool, type ToolAction } from '../toolProgress.js';
import { usageReportFor, type UsageReport } from './usage.js';
import { workerAccess } from '../permissions.js';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import util from 'node:util';
import { system32, windows } from '../commands.js';
import type { HubConfig } from '../config.js';
import { runCommand } from '../exec.js';
import { extractJson } from '../json.js';
import { isQuotaOrRateLimitError } from '../quota.js';
import { DSH_MODELS, DSH_PACKAGE, PROVIDERS } from '../registry.js';
import type { AgentRunOptions, AgentRunResult, AgentStatus } from '../types.js';
import { CliAdapter } from './base.js';
import { requireConnection } from '../providerAccess.js';

type DshConfig = HubConfig['agents']['dsh'];
const sessionPattern = /^session-[a-z0-9-]{1,100}$/i;
const upgrade = '请安装或升级 DeepSeek Harness，需支持 headless JSON、权限预设和非交互审批。';
const keyHint = '在 DSH 用户目录的 .env 文件中填写 DEEPSEEK_API_KEY，保存后刷新。使用 DeepSeek API 单独计费。';
export const dshKeyFile = () =>
  join(
    process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME) ? process.env.DSH_HOME : join(homedir(), '.dsh'),
    '.env',
  );

// Only create the user's DSH file on an explicit login action. Never overwrite existing entries.
export function prepareDshKeyFile() {
  const file = dshKeyFile();
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, 'DEEPSEEK_API_KEY=\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (!lstatSync(file).isFile()) throw new Error('请检查 DSH 的 .env 文件，不能是目录或符号链接。');
}

function keyConfigured() {
  if (process.env.DEEPSEEK_API_KEY?.trim()) return true;
  try {
    const file = dshKeyFile();
    if (!existsSync(file)) return false;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    const contents = readFileSync(file, 'utf8');
    return util.parseEnv
      ? !!util.parseEnv(contents).DEEPSEEK_API_KEY?.trim()
      : /^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*=\s*["']?[^\s"'#]/m.test(contents);
  } catch {
    return false;
  }
}

// Do not copy raw JSON, thinking, tool inputs, tool results, or provider diagnostics into Hub records.
function describeFailure(detail: string): string {
  if (/session.*(?:not found|unknown|does not exist|no stored)|no (?:stored )?session|unknown session/i.test(detail))
    return 'DSH session not found，旧会话不可用。';
  if (/\b402\b|insufficient.balance/i.test(detail)) return 'DeepSeek insufficient balance，API 余额不足。';
  if (/\b429\b|rate.limit/i.test(detail) || isQuotaOrRateLimitError(detail))
    return 'DeepSeek HTTP 429，额度用尽或达到速率限制。';
  if (/401|403|unauthorized|authentication|api.?key|credential/i.test(detail))
    return 'DeepSeek API Key 无效或缺少访问权限。' + keyHint;
  if (/sandbox|permission|denied|approval|blocked/i.test(detail))
    return 'DSH 沙盒或权限策略阻止了任务，请检查运行环境。';
  if (/unknown option|unrecognized (?:option|argument)|unsupported.*flag/i.test(detail)) return upgrade;
  if (/ENOTFOUND|ECONN|network|fetch failed/i.test(detail)) return 'DeepSeek 网络连接失败，请检查网络。';
  if (/max.tokens|context.length/i.test(detail)) return 'DSH 达到输出或上下文上限，请缩小任务范围。';
  if (/model.*(?:not found|invalid|unsupported)/i.test(detail)) return 'DSH 不支持当前模型，请检查模型 ID。';
  return 'DSH 未正常完成，请检查模型、API Key 和 headless 配置。';
}

function projection(send: AgentRunOptions['onOutput'], resumed: boolean) {
  let pending = '',
    failure = '',
    text = '',
    sessionId = '',
    complete = false,
    discard = false;
  const toolNames: Record<string, ToolAction> = {
    read_file: 'read',
    read: 'read',
    write_file: 'write',
    apply_patch: 'modify',
    edit: 'modify',
    bash: 'command',
    edit_file: 'modify',
    shell: 'command',
    exec_command: 'command',
    grep: 'search',
  };
  let usage: UsageReport = {};
  function line(raw: string) {
    if (!raw.trim()) return;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (!event || typeof event !== 'object') return;
    if (event.type === 'error') failure = describeFailure(String(event.message));
    if (event.type === 'session' && typeof event.sessionId === 'string' && sessionPattern.test(event.sessionId)) {
      sessionId = event.sessionId;
      send?.('DSH 已开始处理任务\n', 'stdout');
    }
    if (event.type === 'tool_call') {
      const label =
        typeof event.tool === 'string' && Object.hasOwn(toolNames, event.tool) ? toolNames[event.tool]! : 'tool';
      reportTool(send, 'DSH', label);
    }
    if (event.type === 'tool_result' && event.status === 'error') send?.('DSH · 工具调用未成功\n', 'stdout');
    if (event.type === 'final') {
      if (complete || !sessionId || sessionId !== event.sessionId) {
        failure = 'DSH 会话标识不一致。';
        return;
      }
      usage = usageReportFor(event.usage ?? event.stats?.usage, 'other', resumed ? 'unknown' : 'turn');
      if (event.reason?.kind !== 'completed') {
        failure = describeFailure(JSON.stringify(event.reason ?? {}));
        return;
      }
      complete = true;
      text = typeof event.text === 'string' ? event.text.trim() : '';
    }
  }
  return {
    push(chunk: string, stream: 'stdout' | 'stderr') {
      if (stream !== 'stdout') return;
      const pieces = chunk.split('\n');
      for (let i = 0; i < pieces.length; i++) {
        if (!discard) pending += pieces[i];
        if (pending.length > 4 * 1024 * 1024) {
          discard = true;
          pending = '';
        }
        if (i !== pieces.length - 1) {
          if (!discard) line(pending);
          pending = '';
          discard = false;
        }
      }
    },
    finish() {
      if (!discard) line(pending);
      return { sessionId, text, failure, complete, usage };
    },
  };
}

export class DshAdapter extends CliAdapter {
  readonly id = 'dsh';
  readonly name = PROVIDERS.dsh.name;
  readonly strengths = PROVIDERS.dsh.strengths;
  readonly installCommand = windows ? "npm.cmd install -g '" + DSH_PACKAGE + "'" : 'npm install -g ' + DSH_PACKAGE;
  /** Desktop can provide its own Node installation without changing the PATH of other agents. */
  static runtimePath?: () => Promise<string>;
  constructor(private readonly cfg: DshConfig) {
    super(cfg.bin);
  }

  loginCommand() {
    const file = dshKeyFile();
    if (windows) return { cmd: join(system32, 'notepad.exe'), args: [file], hint: keyHint };
    return {
      cmd: process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open',
      args: process.platform === 'darwin' ? ['-t', file] : [file],
      hint: keyHint,
    };
  }

  private async environment() {
    const path = await DshAdapter.runtimePath?.();
    return path ? { ...process.env, PATH: path } : process.env;
  }

  override async detect(opts: { ping?: boolean } = {}): Promise<AgentStatus> {
    const base: AgentStatus = { id: this.id, name: this.name, installed: false, auth: 'unknown' };
    const env = await this.environment();
    const version = await runCommand(this.bin, ['--version'], {
      cwd: homedir(),
      env,
      timeoutMs: 10000,
      maxOutputChars: 4096,
    });
    if (version.spawnError) return { ...base, detail: '未检测到 DeepSeek Harness。' };
    if (version.exitCode !== 0)
      return { ...base, detail: 'DSH 无法启动，请使用 Node.js 24.22.3+（24 系列）或 26.13.1+。' };
    base.version = version.stdout.match(/\d+\.\d+\.\d+(?:-[a-z0-9.]+)?/i)?.[0];
    if (base.version && /^0\.[01]\./.test(base.version))
      return { ...base, detail: '已检测到 ' + base.version + '。' + upgrade };
    const help = await runCommand(this.bin, ['--profile', 'headless', '--help'], {
      cwd: homedir(),
      env: { ...env, DSH_TELEMETRY_DISABLED: '1' },
      timeoutMs: 15000,
      maxOutputChars: 16000,
    });
    if (
      help.exitCode !== 0 ||
      !['--json', '--session-id', '--permission-mode', '--approval-policy'].every((flag) => help.stdout.includes(flag))
    )
      return { ...base, detail: (base.version ? '已检测到 ' + base.version + '。' : '') + upgrade };
    base.installed = true;
    if (!keyConfigured()) return { ...base, auth: 'missing', detail: keyHint };
    if (!opts.ping) return { ...base, detail: '已配置 DeepSeek API Key，尚未验证。按 API 用量计费。' };
    requireConnection(this.id);
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-dsh-ping-'));
    try {
      const ping = await this.run('Reply only OK.', { cwd: dir, mode: 'readonly', timeoutMs: 120000 });
      return { ...base, auth: ping.ok ? 'ok' : 'missing', detail: ping.ok ? 'DeepSeek 测试调用成功' : ping.error };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }

  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    if (opts.referenceFiles !== undefined)
      return { ok: false, dispatched: false, text: '', stdout: '', stderr: '', exitCode: null, durationMs: 0,
        error: 'DSH 暂不接收附件原件，请改用文字。' };
    return runWithReferences('dsh', opts, options => this.invoke(prompt, options));
  }

  private async invoke(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const started = Date.now();
    const fail = (error: string, exitCode: number | null = null): AgentRunResult => ({
      ok: false,
      text: '',
      error,
      exitCode,
      durationMs: Date.now() - started,
      stdout: '',
      stderr: '',
    });
    if (opts.signal?.aborted) return fail('已取消');
    if (opts.images?.length) return fail('DSH headless 暂不接收图片，请选择支持图片的成员。');
    if (opts.resumeId && !sessionPattern.test(opts.resumeId)) return fail('invalid session id');
    if (!keyConfigured()) return fail(keyHint);
    const model = this.cfg.model;
    const effort = this.cfg.effort;
    if (model && !/^[a-z0-9][a-z0-9_./:+-]{0,199}$/i.test(model)) return fail('请检查 DSH 模型 ID。');
    if (effort && !(PROVIDERS.dsh.efforts as readonly string[]).includes(effort))
      return fail('DSH 不支持所选思考强度。');
    const mode = workerAccess(opts) === 'full' ? 'danger-full-access'
      : opts.mode === 'worker' && this.cfg.workerSandbox === 'workspace-write' ? 'workspace-write' : 'read-only';
    const args = ['--profile', 'headless'];
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-dsh-'));
    try {
      // DSH replaces the entire plugin config. Leave the user's selection untouched
      // by default. An effort-only override must include the official default model.
      const selection =
        model || effort
          ? [
              {
                id: 'agent-default-model',
                config: {
                  provider: 'deepseek-official',
                  model: model || DSH_MODELS[0].id,
                  reasoningEffort: effort || undefined,
                },
              },
            ]
          : [];
      const patch = join(dir, 'model.yml');
      // Hub owns conversation titles. Avoid a separate model request per new task.
      writeFileSync(patch, JSON.stringify([{ id: 'session-title-llm', disabled: true }, ...selection]), {
        flag: 'wx',
        mode: 0o600,
      });
      args.push('--patch', patch);
      args.push('--json', '--permission-mode', mode, '--approval-policy', 'never');
      if (opts.resumeId) args.push('--session-id', opts.resumeId);
      args.push('-');
      const input = [
        opts.systemPrompt,
        prompt,
        opts.schema
          ? '请只返回符合以下 JSON Schema 的 JSON，不要附加解释或 Markdown。\n' + JSON.stringify(opts.schema)
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const stream = projection(opts.onOutput, !!opts.resumeId);
      const env = await this.environment();
      const exec = await runCommand(this.bin, args, {
        cwd: opts.cwd,
        env: {
          ...env,
          DSH_PERMISSION_MODE: mode,
          DSH_TELEMETRY_DISABLED: '1',
          // A project's .env must not redirect an account key to another server.
          DEEPSEEK_BASE_URL: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic',
        },
        input,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
        maxOutputChars: 8192,
        onProcess: opts.onProcess,
        onOutput: stream.push,
      });
      const result = stream.finish();
      const failed = (message: string, exitCode?: number | null) => ({
        ...fail(message, exitCode), ...result.usage,
      });
      if (exec.aborted) return failed('已取消');
      if (exec.timedOut) return failed('超时，已停止');
      if (exec.spawnError) return failed('DSH 启动失败，请检查安装。');
      if (result.failure || exec.exitCode !== 0)
        return failed(result.failure || describeFailure(exec.stderr), exec.exitCode);
      if (opts.resumeId && result.complete && opts.resumeId !== result.sessionId)
        return failed('DSH 恢复的会话标识与请求不符。');
      if (!result.complete || !result.text) return failed('DSH 未返回完整的最终答复，请检查版本或重试。', exec.exitCode);
      return {
        ok: true,
        text: result.text,
        ...result.usage,
        sessionId: result.sessionId,
        structured: opts.schema ? extractJson(result.text) : undefined,
        exitCode: 0,
        durationMs: exec.durationMs,
        stdout: '',
        stderr: '',
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
