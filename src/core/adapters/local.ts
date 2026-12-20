import type { AgentAdapter } from './base.js';
import type { AgentRunOptions, AgentRunResult, AgentStatus } from '../types.js';
import { PROVIDERS } from '../registry.js';
import { localChoice } from '../connections.js';
import { listLocalModels, runLocalModel, testLocalModel } from '../localModels/index.js';
import type { LocalProviderId } from '../localModels/types.js';
import { canSendText, failedText, readOnlyHint } from './text.js';

export class LocalAdapter implements AgentAdapter {
  readonly installCommand = '';
  constructor(
    readonly id: LocalProviderId,
    private readonly model?: string,
  ) {}
  get name() {
    return PROVIDERS[this.id].name;
  }
  get strengths() {
    return PROVIDERS[this.id].strengths;
  }
  loginCommand() {
    return { cmd: '', args: [], hint: '请在「模型与连接」选择已在本机运行的模型。' };
  }
  private ref() {
    const { port, model } = localChoice(this.id);
    const modelId = this.model || model;
    return modelId ? { service: { provider: this.id, port }, modelId } : undefined;
  }
  async detect(opts: { ping?: boolean } = {}): Promise<AgentStatus> {
    const state: AgentStatus = { id: this.id, name: this.name, auth: 'missing', installed: false };
    try {
      const ref = this.ref();
      if (!ref) return { ...state, detail: '尚未选择本地模型。' };
      const found = (await listLocalModels(ref.service, { timeoutMs: 4500 })).find((m) => m.id === ref.modelId);
      state.installed = true;
      if (!found?.dispatchAllowed || found.source !== 'local')
        return { ...state, detail: found?.blockedReason || '该模型不在本机或来源未确认。' };
      if (opts.ping) {
        const test = await testLocalModel(ref);
        if (!test.ok) return { ...state, detail: test.error };
      }
      return { ...state, auth: 'ok', detail: ref.modelId + ' · 本机模型' };
    } catch {
      return { ...state, detail: '请检查本地服务和所选模型。' };
    }
  }
  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    if (!canSendText(opts)) return failedText(readOnlyHint);
    const ref = this.ref();
    if (!ref) return failedText('尚未选择本地模型。');
    const { timeoutMs, signal, onOutput, systemPrompt, schema, usageTag } = opts;
    const result = await runLocalModel(ref, prompt, {
      mode: 'readonly',
      stream: true,
      timeoutMs,
      signal,
      onOutput,
      systemPrompt,
      schema,
      usageTag,
    });
    if (result.toolCalls?.length) return { ...failedText(readOnlyHint), tokens: result.tokens };
    return result;
  }
}
