import { request, type IncomingMessage } from 'node:http';
import { fail, LocalModelError, safeError } from './errors.js';
import type { LocalRequestOptions, LocalServiceConfig } from './types.js';

export type Endpoint = Required<LocalServiceConfig>;
export type Context = { service: Endpoint; signal: AbortSignal };
export function endpoint(config: LocalServiceConfig): Endpoint {
  if (
    !config ||
    !['ollama', 'lmstudio'].includes(config.provider) ||
    Object.keys(config).some((key) => !['host', 'provider', 'port'].includes(key))
  )
    fail('INVALID_ENDPOINT');
  const { provider, host = '127.0.0.1', port = provider === 'ollama' ? 11434 : 1234 } = config;
  if ((host !== '127.0.0.1' && host !== '::1') || !Number.isInteger(port) || port < 1 || port > 65535)
    fail('INVALID_ENDPOINT');
  return { provider, host, port };
}

// One deadline covers metadata lookup, local-source checks, headers and the entire body.
export async function timed<T>(
  config: LocalServiceConfig,
  options: LocalRequestOptions,
  defaultMs: number,
  action: (ctx: Context) => Promise<T>,
): Promise<T> {
  const service = endpoint(config);
  const ms = options.timeoutMs ?? defaultMs;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) fail('INVALID_REQUEST');
  const control = new AbortController();
  const cancel = () => control.abort(new LocalModelError('CANCELLED'));
  if (options.signal?.aborted) fail('CANCELLED');
  options.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => control.abort(new LocalModelError('TIMEOUT')), ms);
  try {
    const value = await action({ service, signal: control.signal });
    control.signal.throwIfAborted();
    return value;
  } catch (error) {
    if (control.signal.aborted) throw control.signal.reason;
    throw safeError(error);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
    control.abort();
  }
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_RESPONSE');
  return value as Record<string, unknown>;
}
export function parse(value: string) {
  try {
    return object(JSON.parse(value));
  } catch {
    fail('INVALID_RESPONSE');
  }
}

const maxBytes = 16 * 1024 * 1024;

// Fixed relative paths, a literal IP and a fresh direct socket. Never follow a Location
// header, use proxy variables, forward caller headers or construct a URL from a model ID.
export async function open(
  ctx: Context,
  path: string,
  body?: unknown,
  onDispatch?: () => void,
): Promise<IncomingMessage> {
  const {
    service: { host, port },
    signal,
  } = ctx;
  signal.throwIfAborted();
  if (!/^\/[a-z0-9/]+$/.test(path) || path.includes('//')) fail('INVALID_ENDPOINT');
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload && Buffer.byteLength(payload) > maxBytes) fail('INVALID_REQUEST');
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        agent: false,
        signal,
        method: payload ? 'POST' : 'GET',
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      },
      resolve,
    );
    req.on('error', () => reject(new LocalModelError('SERVICE_OFFLINE')));
    req.end(payload);
    onDispatch?.();
  });
  const status = response.statusCode ?? 0;
  if (status >= 200 && status < 300) return response;
  response.destroy();
  if (status >= 300 && status < 400) fail('REDIRECT_BLOCKED', status);
  if (status === 401 || status === 403) fail('AUTH_REQUIRED', status);
  if (status === 404 && body !== undefined) fail('MODEL_NOT_FOUND', status);
  if (status === 503 || status === 429) fail('MODEL_UNAVAILABLE', status);
  if (status === 400 || status === 422) fail('INVALID_REQUEST', status);
  fail('HTTP_ERROR', status);
}

export async function* chunks(response: IncomingMessage) {
  let bytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for await (const buf of response) {
      bytes += buf.length;
      if (bytes > maxBytes) fail('INVALID_RESPONSE');
      yield decoder.decode(buf, { stream: true });
    }
    const end = decoder.decode();
    if (end) yield end;
  } catch (e) {
    if (e instanceof LocalModelError) throw e;
    fail(e instanceof TypeError ? 'INVALID_RESPONSE' : 'STREAM_INTERRUPTED');
  } finally {
    response.destroy();
  }
}

export async function readJson(response: IncomingMessage) {
  let raw = '';
  for await (const chunk of chunks(response)) raw += chunk;
  return parse(raw);
}
export async function json(ctx: Context, path: string, body?: unknown) {
  const data = await readJson(await open(ctx, path, body));
  if (data.error) fail('HTTP_ERROR');
  return data;
}

export async function optionalJson(ctx: Context, path: string) {
  try {
    return await json(ctx, path);
  } catch (error) {
    if (error instanceof LocalModelError && (error.status === 404 || error.status === 405)) return;
    throw error;
  }
}
