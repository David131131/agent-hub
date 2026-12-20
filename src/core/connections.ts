import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicJson, hubHome } from './configFiles.js';
import type { LocalProviderId } from './localModels/types.js';

const port = z.number().int().min(1).max(65535);
const model = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/);
export const localProvider = z.enum(['ollama', 'lmstudio']);
export const localSelection = z.object({ provider: localProvider, port, model: model.optional() }).strict();
export const secureEndpoint = z
  .string()
  .trim()
  .max(1024)
  .url()
  .refine((s) => {
    try {
      const url = new URL(s);
      return (
        /^https:\/\//i.test(s) &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !/[\\\s]/.test(s)
      );
    } catch {
      return false;
    }
  }, '请填写 HTTPS 服务根地址，不要在地址中包含密钥。')
  .transform((s) => new URL(s).href.replace(/\/+$/, ''));
export const apiSelection = z
  .object({
    url: secureEndpoint,
    model,
    key: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[\x21-\x7e]+$/),
  })
  .strict();
export type ApiSelection = z.infer<typeof apiSelection>;
const service = z.object({ port, model: model.optional() }).strict();
const stored = z
  .object({
    ollama: service.optional(),
    lmstudio: service.optional(),
    api: z
      .object({ url: secureEndpoint, model, sealed: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
const file = () => join(hubHome(), 'connections.json');
function read(): z.infer<typeof stored> {
  const path = file();
  if (!existsSync(path)) return {};
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw Error();
    return stored.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    throw Error('无法读取本机连接设置，已停止使用该配置。');
  }
}
export function localChoice(provider: LocalProviderId) {
  return read()[provider] ?? { port: provider === 'ollama' ? 11434 : 1234 };
}
export function saveLocalChoice(value: z.infer<typeof localSelection>) {
  const { provider, port, model } = localSelection.parse(value);
  atomicJson(file(), { ...read(), [provider]: { port, model } });
}
interface Vault {
  seal: (text: string) => string;
  open: (sealed: string) => string;
}
let vault: Vault | undefined;
export function configureConnectionVault(value?: Vault) {
  vault = value;
}
export function saveApiSelection(value: ApiSelection | null) {
  const next = read();
  if (value === null) delete next.api;
  else {
    const result = apiSelection.safeParse(value);
    if (!result.success) throw Error('请检查服务地址、模型和密钥。');
    const { url, model } = result.data;
    if (!vault) throw Error('系统安全存储不可用。');
    // Bind the secret to the chosen endpoint inside the encrypted payload.
    const sealed = vault.seal(JSON.stringify(result.data));
    next.api = { url, model, sealed };
  }
  atomicJson(file(), next);
}
export function connectionSummary() {
  const api = read().api;
  return {
    ollama: localChoice('ollama'),
    lmstudio: localChoice('lmstudio'),
    api: api ? { url: api.url, model: api.model } : undefined,
  };
}
export function apiConfigured() {
  return vault ? !!read().api : !!apiCredentials();
}
export function apiCredentials(): ApiSelection | undefined {
  const api = read().api;
  if (vault) {
    if (!api) return;
    try {
      const value = apiSelection.parse(JSON.parse(vault.open(api.sealed)));
      if (value.url === api.url && value.model === api.model) return value;
    } catch {}
    throw Error('无法验证自定义接口，请重新配置。');
  }
  // The standalone CLI only accepts a complete set of explicit environment variables.
  const { AGENT_HUB_API_BASE: url, AGENT_HUB_API_MODEL: model, AGENT_HUB_API_KEY: key } = process.env;
  if (!key && !url && !model) return;
  const cfg = apiSelection.safeParse({ url, model, key });
  if (!cfg.success) throw Error('请检查 AGENT_HUB_API_BASE、AGENT_HUB_API_MODEL 与 AGENT_HUB_API_KEY。');
  return cfg.data;
}
