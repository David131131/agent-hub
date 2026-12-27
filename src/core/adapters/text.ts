import type { AgentRunOptions, AgentRunResult } from '../types.js';
import { extractJson } from '../json.js';

export const readOnlyHint = '此成员可对话、规划和评审，不能直接操作文件、命令或媒体。请选择支持执行的成员。';
export function canSendText(opts: AgentRunOptions) {
  return opts.mode === 'readonly' && !opts.isolatedMedia && !opts.images?.length &&
    opts.referenceFiles === undefined && !opts.workerAccess;
}
export function failedText(error: string, start = Date.now()): AgentRunResult {
  return { ok: false, error, text: '', stdout: '', stderr: '', exitCode: null, durationMs: Date.now() - start };
}
export function modelInstructions(opts: AgentRunOptions) {
  return [
    opts.systemPrompt,
    '只能根据提供的文字作答。没有文件、命令或联网工具，不要声称查看或修改过未提供的内容。',
    opts.schema ? '请只返回一个符合以下 JSON Schema 的 JSON 对象。\n' + JSON.stringify(opts.schema) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
export function textAnswer(text: string, start: number, opts: AgentRunOptions, tokens?: number): AgentRunResult {
  if (!text.trim()) return failedText('模型没有返回文字。', start);
  const structured = opts.schema ? extractJson(text) : undefined;
  return { ok: true, text, structured, stdout: '', stderr: '', durationMs: Date.now() - start, exitCode: null, tokens };
}
