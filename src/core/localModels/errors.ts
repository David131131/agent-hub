import type { LocalModelErrorCode } from './types.js';

const messages: Record<LocalModelErrorCode, string> = {
  INVALID_ENDPOINT: '仅支持本机回环地址和 1 至 65535 的整数端口。',
  SERVICE_OFFLINE: '无法连接本地服务，请检查服务状态和端口。',
  AUTH_REQUIRED: '服务要求认证，当前本地连接未提供凭证。',
  MODEL_NOT_FOUND: '找不到此模型，请刷新列表并重新选择。',
  MODEL_UNAVAILABLE: '模型暂不可用，请检查模型加载状态。',
  SOURCE_UNVERIFIED: '无法确认模型在本机运行，未发送推理请求。',
  REMOTE_MODEL_BLOCKED: '本地模式禁止使用云端或其他设备的模型。',
  UNSUPPORTED_CAPABILITY: '模型不支持本次请求的能力。',
  INVALID_RESPONSE: '服务返回了无法识别或过大的响应。',
  INVALID_STRUCTURED_OUTPUT: '返回内容不符合要求的 JSON 格式或结构。',
  STREAM_INTERRUPTED: '输出流意外中断，请检查服务后手动重试。',
  REDIRECT_BLOCKED: '本地服务返回重定向，已阻止跳转。',
  TIMEOUT: '本地请求超时，请检查模型加载和资源占用。',
  CANCELLED: '已取消本地请求。',
  HTTP_ERROR: '本地模型服务返回错误，请检查服务状态。',
  INVALID_REQUEST: '本地模型请求参数无效。',
  READONLY_REQUIRED: '本地模型暂时只支持只读请求。',
};

export class LocalModelError extends Error {
  constructor(
    readonly code: LocalModelErrorCode,
    readonly status?: number,
  ) {
    super(messages[code]);
    this.name = 'LocalModelError';
  }
}
export function fail(code: LocalModelErrorCode, status?: number): never {
  throw new LocalModelError(code, status);
}
export function safeError(error: unknown) {
  return error instanceof LocalModelError ? error : new LocalModelError('INVALID_RESPONSE');
}
