import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../exec.js';
import { PROVIDERS, KIMI_PACKAGE } from '../registry.js';
import type { AgentRunOptions, AgentRunResult, AgentStatus } from '../types.js';
import { CliAdapter } from './base.js';
import { requireConnection } from '../providerAccess.js';
import { canSendText, failedText, modelInstructions, readOnlyHint, textAnswer } from './text.js';
import { usageReportFor, type UsageReport } from './usage.js';

const upgrade = '请安装新版 Kimi Code CLI 2.10 或更新的 2.x 版本。旧版 Python kimi-cli 不支持此接入方式。';
const profile =
  '---\nname: hub-readonly\ndescription: Text-only planning and review\ntools: []\nsubagents: []\n---\nUse only the text provided by Agent Hub. You have no tools. Never perform external actions.';

export class KimiAdapter extends CliAdapter {
  readonly id = 'kimi' as const;
  readonly name = PROVIDERS.kimi.name;
  readonly strengths = PROVIDERS.kimi.strengths;
  readonly installCommand = 'npm install -g ' + KIMI_PACKAGE;
  static runtimePath?: () => Promise<string>;
  constructor(private readonly settings: { bin: string; model?: string }) {
    super(settings.bin);
  }
  loginCommand() {
    return { cmd: this.bin, args: ['login'], hint: '在 Kimi Code 官方流程完成登录，再返回这里刷新。' };
  }
  private async env() {
    return { ...process.env, PATH: (await KimiAdapter.runtimePath?.()) ?? process.env.PATH, NO_COLOR: '1' };
  }
  private async probe(env: NodeJS.ProcessEnv, signal?: AbortSignal) {
    const v = await runCommand(this.bin, ['--version'], { cwd: tmpdir(), timeoutMs: 10000, env, signal });
    const version = v.stdout.trim().match(/^(?:kimi(?: code)?(?: cli)?[, ]+(?:version )?v?)?(\d+\.\d+\.\d+)$/i)?.[1];
    const supported = version?.startsWith('2.') && Number(version.split('.')[1]) >= 10;
    return { version, installed: !!supported && v.exitCode === 0 && !v.aborted && !v.timedOut };
  }
  async detect(opts: { ping?: boolean } = {}): Promise<AgentStatus> {
    const env = await this.env();
    const state = await this.probe(env);
    const base = { id: this.id, name: this.name, ...state };
    if (!state.installed)
      return { ...base, auth: 'unknown', detail: state.version ? upgrade : '未找到兼容的 Kimi Code CLI。' };
    if (opts.ping) {
      requireConnection(this.id);
      const test = await this.run('Reply with OK.', { mode: 'readonly', cwd: tmpdir(), timeoutMs: 60000 });
      return { ...base, auth: test.ok ? 'ok' : 'missing', detail: test.ok ? '测试调用成功' : test.error };
    }
    // No raw provider configuration is returned, logged or persisted.
    const models = await this.models(env);
    const known = models.length > 0;
    return {
      ...base,
      auth: known ? 'unknown' : 'missing',
      detail: known ? '已发现模型，点击测试连接验证账号。' : '请先登录 Kimi Code 并选择默认模型。',
    };
  }
  async models(env?: NodeJS.ProcessEnv): Promise<string[]> {
    if (!env) {
      env = await this.env();
      if (!(await this.probe(env)).installed) return [];
    }
    const result = await runCommand(this.bin, ['provider', 'list', '--json'], { cwd: tmpdir(), timeoutMs: 12000, env });
    if (result.exitCode !== 0) return [];
    try {
      const models = JSON.parse(result.stdout).models;
      return models && typeof models === 'object' && !Array.isArray(models)
        ? Object.keys(models).filter(validAlias).slice(0, 200)
        : [];
    } catch {
      return [];
    }
  }
  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const start = Date.now();
    if (!canSendText(opts)) {
      const failure = failedText(readOnlyHint, start);
      return opts.referenceFiles === undefined ? failure : { ...failure, dispatched: false };
    }
    if (opts.signal?.aborted) return failedText('已取消', start);
    const env = await this.env();
    const state = await this.probe(env, opts.signal);
    if (!state.installed) return failedText(opts.signal?.aborted ? '已取消' : upgrade, start);
    const model = this.settings.model;
    if (model && !validAlias(model)) return failedText('Kimi 模型别名无效。', start);
    const cwd = await mkdtemp(join(tmpdir(), 'agent-hub-kimi-'));
    try {
      const path = join(cwd, 'agent.md');
      await writeFile(path, profile, { mode: 0o600, flag: 'wx' });
      // A new temporary work directory prevents project-level instructions and hooks from being loaded.
      const args = ['--agent-file', path, '--skills-dir', cwd, '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      const text = modelInstructions(opts) + '\n\n' + prompt;
      args.push('--prompt', text);
      const result = await runCommand(this.bin, args, {
        cwd,
        env,
        signal: opts.signal,
        timeoutMs: opts.timeoutMs ?? 180000,
        maxOutputChars: 2_000_000,
      });
      if (result.aborted || result.timedOut) return failedText(result.aborted ? '已取消' : 'Kimi 请求超时。', start);
      if (result.exitCode !== 0 || result.spawnError) {
        const details = result.stderr + ' ' + result.stdout;
        return failedText(
          /quota|rate.limit|429/i.test(details)
            ? 'Kimi 额度不足或限流（429）'
            : /unauthorized|not logged|login|401/i.test(details)
              ? '请重新登录 Kimi Code。'
              : 'Kimi 调用失败，请检查版本、登录状态和模型配置。',
          start,
        );
      }
      let answer = '',
        usage: UsageReport = {};
      for (const line of result.stdout.split('\n')) {
        if (!line.trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (
          event?.role === 'tool' ||
          event?.tool_calls?.length ||
          (Array.isArray(event?.content) && event.content.some((p: { type?: string }) => p?.type === 'tool_use'))
        )
          return failedText(readOnlyHint, start);
        if (event?.role !== 'assistant') continue;
        if (typeof event.content === 'string') answer = event.content;
        else if (Array.isArray(event.content))
          answer = event.content
            .filter((p: { type: string }) => p?.type === 'text')
            .map((p: { text?: string }) => p.text)
            .join('');
        const report = usageReportFor(event.usage, 'other', 'unknown');
        if (report.tokenUsage) usage = report;
      }
      return { ...textAnswer(answer, start, opts), ...usage, exitCode: result.exitCode };
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  }
}
const validAlias = (s: string) => /^[a-zA-Z0-9_][a-zA-Z0-9_.:/@+-]{0,199}$/.test(s);
