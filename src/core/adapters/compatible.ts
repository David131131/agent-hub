import type { AgentAdapter } from './base.js';
import { CLOUD_ENDPOINTS, PROVIDERS, type ApiProvider } from '../registry.js';
import type { AgentRunOptions, AgentRunResult, AgentStatus } from '../types.js';
import { apiCredentials, apiConfigured, apiEnvPrefix, type ApiSelection } from '../connections.js';
import { canSendText, failedText, modelInstructions, readOnlyHint, textAnswer } from './text.js';
import { usageReportFor } from './usage.js';

async function readResponse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  let count = 0,
    text = '';
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    count += value.byteLength;
    if (count > 4_000_000) {
      await reader.cancel();
      throw Error();
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}
export class CompatibleAdapter implements AgentAdapter {
  readonly name: string;
  readonly strengths: string;
  readonly installCommand = '';
  constructor(
    private readonly model?: string,
    readonly id: ApiProvider = 'compatible',
  ) {
    this.name = PROVIDERS[id].name;
    this.strengths = PROVIDERS[id].strengths;
  }
  loginCommand() {
    const prefix = apiEnvPrefix(this.id);
    const endpoints =
      this.id === 'compatible'
        ? '兼容 Chat Completions 的 HTTPS 地址'
        : CLOUD_ENDPOINTS[this.id].map((entry) => entry.url).join(' 或 ');
    return {
      cmd: '',
      args: [],
      hint: `${this.name} 使用 API 连接。请在当前终端设置 ${prefix}BASE、${prefix}MODEL 和 ${prefix}KEY。基础地址为 ${endpoints}。桌面版请在「模型与连接」中单独配置。`,
    };
  }
  async detect(opts: { ping?: boolean } = {}): Promise<AgentStatus> {
    const base = { id: this.id, name: this.name, installed: true };
    try {
      if (opts.ping) {
        const config = apiCredentials(this.id);
        if (!config) return { ...base, auth: 'missing', detail: '尚未配置此服务。' };
        const r = await this.request('Reply with OK.', { cwd: '', mode: 'readonly', timeoutMs: 60000 }, config);
        if (!r.ok) return { ...base, auth: 'missing', detail: r.error };
        return {
          ...base,
          auth: 'ok',
          pingPassed: true,
          pingTarget: this.id,
          pingModel: this.model || config.model,
          detail: '测试调用成功',
        };
      }
      const ready = apiConfigured(this.id);
      return {
        ...base,
        auth: ready ? 'unknown' : 'missing',
        detail: ready ? '已配置，点击测试连接。' : '尚未配置此服务。',
      };
    } catch {
      return { ...base, auth: 'missing', detail: '请检查本机连接设置。' };
    }
  }
  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    const refused = (reason: string) => ({ ...failedText(reason), dispatched: false });
    if (!canSendText(opts)) return refused(readOnlyHint);
    if (opts.signal?.aborted) return refused('已取消');
    let config;
    try {
      config = apiCredentials(this.id);
    } catch {
      return refused('请检查本机连接设置。');
    }
    if (!config) return refused('请先在账号页连接此服务。');
    return this.request(prompt, opts, config);
  }
  private async request(prompt: string, opts: AgentRunOptions, config: ApiSelection): Promise<AgentRunResult> {
    const start = Date.now();
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 180000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      const res = await fetch(config.url + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key },
        body: JSON.stringify({
          model: this.model || config.model,
          stream: false,
          messages: [
            { role: 'system', content: modelInstructions(opts) },
            { role: 'user', content: prompt },
          ],
        }),
      });
      // Token usage belongs to the request, even when a reply cannot be used.
      const body = res.ok ? await readResponse(res) : await readResponse(res).catch(() => undefined);
      const usage = usageReportFor(body?.usage, 'compatible', 'request');
      const failure = (message: string, errorKind: AgentRunResult['errorKind'] = 'service'): AgentRunResult =>
        ({ ...failedText(message, start), ...usage, errorKind });
      if (!res.ok) {
        if (res.status === 429) return failure('接口限流（429）', 'rate-limit');
        if ([401, 403].includes(res.status)) return failure('接口授权失败，请检查密钥。', 'auth');
        return failure('接口请求失败（HTTP ' + res.status + '）');
      }
      const choice = body?.choices?.[0];
      if (choice?.message?.tool_calls?.length || choice?.message?.function_call) return failure(readOnlyHint);
      if (typeof choice?.message?.content !== 'string' || (choice.finish_reason && choice.finish_reason !== 'stop'))
        return failure('接口未返回完整的文本回复。');
      if (!choice.message.content.trim()) return failure('模型没有返回文字。');
      return { ...textAnswer(choice.message.content, start, opts), ...usage };
    } catch {
      return failedText(
        opts.signal?.aborted
          ? '已取消'
          : timeout.aborted
            ? '模型接口请求超时。'
            : '连接失败，请核对 HTTPS 地址、密钥与模型。',
        start,
      );
    }
  }
}
