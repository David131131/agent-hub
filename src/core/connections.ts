import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicJson, hubHome } from './configFiles.js';
import { CLOUD_ENDPOINTS, CLOUD_IDS, type ApiProvider, type CloudId } from './registry.js';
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
const cloudId = z.enum(CLOUD_IDS);
export const apiSelection = z
  .object({
    provider: cloudId.optional(),
    url: secureEndpoint,
    model,
    key: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[\x21-\x7e]+$/),
  })
  .strict()
  .refine(
    ({ provider, url }) => !provider || CLOUD_ENDPOINTS[provider].some((endpoint) => endpoint.url === url),
    '地址与所选服务商不匹配。',
  );
export type ApiSelection = z.infer<typeof apiSelection>;
export const apiChange = z
  .union([apiSelection, z.object({ provider: cloudId, remove: z.literal(true) }).strict()])
  .nullable();
export type ApiChange = z.infer<typeof apiChange>;
const storedApi = z.object({ url: secureEndpoint, model, sealed: z.string().min(1) }).strict();
const service = z.object({ port, model: model.optional() }).strict();
const stored = z
  .object({
    ollama: service.optional(),
    lmstudio: service.optional(),
    api: storedApi.optional(), // v0.7.0 custom API, kept in place for upgrades
    providers: z.record(cloudId, storedApi).optional(),
  })
  .strict();
const file = () => join(hubHome(), 'connections.json');
function read(): z.infer<typeof stored> {
  const path = file();
  if (!existsSync(path)) return {};
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072) throw Error();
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
export function saveApiSelection(change: ApiChange) {
  const result = apiChange.safeParse(change);
  if (!result.success) throw Error('请检查服务商、地址、模型和密钥。');
  const value = result.data;
  const next = read();
  if (!value) delete next.api;
  else if ('remove' in value) {
    if (next.providers) delete next.providers[value.provider];
  } else {
    if (!vault) throw Error('系统安全存储不可用。');
    // Bind the provider as well as the destination and model inside the encrypted payload.
    const record = { url: value.url, model: value.model, sealed: vault.seal(JSON.stringify(value)) };
    if (value.provider) (next.providers ??= {})[value.provider] = record;
    else next.api = record;
  }
  atomicJson(file(), next);
}
export function connectionSummary() {
  const data = read();
  const providers: Partial<Record<CloudId, { url: string; model: string }>> = {};
  for (const id of CLOUD_IDS) {
    const entry = data.providers?.[id];
    if (entry) providers[id] = { url: entry.url, model: entry.model };
  }
  return {
    ollama: data.ollama ?? { port: 11434 },
    lmstudio: data.lmstudio ?? { port: 1234 },
    api: data.api ? { url: data.api.url, model: data.api.model } : undefined,
    providers,
  };
}

function getRecord(id: ApiProvider) {
  const data = read();
  return id === 'compatible' ? data.api : data.providers?.[id];
}
export function apiConfigured(id: ApiProvider = 'compatible') {
  return vault ? !!getRecord(id) : !!apiCredentials(id);
}
export function apiEnvPrefix(id: ApiProvider) {
  return id === 'compatible' ? 'AGENT_HUB_API_' : 'AGENT_HUB_' + id.toUpperCase() + '_API_';
}
export function apiCredentials(id: ApiProvider = 'compatible'): ApiSelection | undefined {
  const provider = id === 'compatible' ? undefined : id;
  if (vault) {
    const api = getRecord(id);
    if (!api) return;
    try {
      const value = apiSelection.parse(JSON.parse(vault.open(api.sealed)));
      if (value.provider === provider && value.url === api.url && value.model === api.model) return value;
    } catch {}
    throw Error('无法验证模型接口，请重新配置。');
  }
  // Separate namespaces prevent a missing credential from falling back to a different service.
  const prefix = apiEnvPrefix(id);
  const url = process.env[prefix + 'BASE'];
  const model = process.env[prefix + 'MODEL'];
  const key = process.env[prefix + 'KEY'];
  if (!key && !url && !model) return;
  const cfg = apiSelection.safeParse({ ...(provider ? { provider } : {}), url, model, key });
  if (!cfg.success) throw Error('请检查 ' + prefix + 'BASE、' + prefix + 'MODEL 与 ' + prefix + 'KEY。');
  return cfg.data;
}
