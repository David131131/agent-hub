import type { AgentAdapter } from './base.js';
import { CLOUD_ENDPOINTS, PROVIDERS, type ApiProvider } from '../registry.js';
import type { AgentRunOptions, AgentRunResult, AgentStatus } from '../types.js';
import { apiCredentials, apiConfigured, apiEnvPrefix } from '../connections.js';
import { canSendText, failedText, modelInstructions, readOnlyHint, textAnswer } from './text.js';
import { reportedTokens } from './usage.js';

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
        const r = await this.run('Reply with OK.', { cwd: '', mode: 'readonly', timeoutMs: 60000 });
        return { ...base, auth: r.ok ? 'ok' : 'missing', detail: r.ok ? '测试调用成功' : r.error };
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
    const start = Date.now();
    if (!canSendText(opts)) return failedText(readOnlyHint, start);
    if (opts.signal?.aborted) return failedText('已取消', start);
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 180000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      const config = apiCredentials(this.id);
      if (!config) return failedText('请先在账号页连接此服务。', start);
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
      if (!res.ok) {
        await res.body?.cancel();
        return failedText(
          [401, 403].includes(res.status)
            ? '接口授权失败，请检查密钥。'
            : res.status === 429
              ? '接口限流（429）'
              : '接口请求失败（HTTP ' + res.status + '）',
          start,
        );
      }
      const body = await readResponse(res);
      const choice = body.choices?.[0];
      if (choice?.message?.tool_calls?.length || choice?.message?.function_call) return failedText(readOnlyHint, start);
      if (typeof choice?.message?.content !== 'string' || (choice.finish_reason && choice.finish_reason !== 'stop'))
        return failedText('接口未返回完整的文本回复。', start);
      return textAnswer(choice.message.content, start, opts, reportedTokens(body.usage));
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
