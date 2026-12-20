import type { CapabilityState, LocalModelInfo, LocalModelSource } from './types.js';
import type { Endpoint } from './http.js';
import { fail } from './errors.js';

export type Row = Record<string, unknown>;
export function row(v: unknown): Row {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {};
}
export function str(v: unknown) {
  return typeof v === 'string' && v.trim() && v.length <= 512 && !/[\x00-\x1f\x7f]/.test(v) ? v : undefined;
}
export function positive(v: unknown) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}
export function support(v: unknown): CapabilityState {
  return v === true ? 'supported' : v === false ? 'unsupported' : 'unknown';
}
export function remote(...rows: Row[]): LocalModelSource | undefined {
  for (const item of rows) {
    if (item.remote_host || item.remote_model || item.cloud || item.is_cloud || item.source === 'cloud') return 'cloud';
    if (item.remote || item.is_remote || item.source === 'remote' || item.is_local === false || item.remote_device)
      return 'remote';
  }
}
// Record only observed features for a short time. Never cache dispatch permission,
// model source, conversation content, token usage or credentials.
type Feature = 'text' | 'streaming' | 'structuredOutput' | 'toolCalling';
const evidence = new Map<string, { expires: number; features: Set<Feature> }>();
const identities = new WeakMap<LocalModelInfo, string>();
export function observed(info: LocalModelInfo, success: Record<Feature, boolean>) {
  const key = identities.get(info);
  if (!key) return;
  const prior = evidence.get(key);
  const features = prior && prior.expires > Date.now() ? prior.features : new Set<Feature>();
  for (const feature of Object.keys(success) as Feature[]) if (success[feature]) features.add(feature);
  evidence.set(key, { features, expires: Date.now() + 5 * 60_000 });
  if (evidence.size > 128) evidence.delete(evidence.keys().next().value!);
}

export function describe(
  model: Omit<LocalModelInfo, 'dispatchAllowed' | 'blockedReason'>,
  endpoint: Endpoint,
  version?: string,
): LocalModelInfo {
  const blockedReason =
    model.source === 'unknown'
      ? model.provider === 'lmstudio'
        ? '来源未确认，请检查本机 lms、服务端口和 LM Link 关闭状态。'
        : '未确认本机模型文件。'
      : model.source !== 'local'
        ? '仅本机模式不可用。'
        : model.availability !== 'available'
          ? '模型暂不可用。'
          : model.capabilities.text === 'unsupported'
            ? '不支持文本对话。'
            : undefined;
  const info = { ...model, dispatchAllowed: !blockedReason, blockedReason };
  if (!blockedReason) {
    const key = JSON.stringify([
      endpoint,
      info.id,
      version,
      info.sizeBytes,
      info.architecture,
      info.format,
      info.quantization,
    ]);
    identities.set(info, key);
    const previous = evidence.get(key);
    if (previous && previous.expires > Date.now()) {
      for (const feature of previous.features)
        if (info.capabilities[feature] === 'unknown') info.capabilities[feature] = 'supported';
    }
  }
  return info;
}
export function requireLocal(model: LocalModelInfo) {
  if (model.source === 'unknown') fail('SOURCE_UNVERIFIED');
  if (model.source !== 'local') fail('REMOTE_MODEL_BLOCKED');
  if (model.availability !== 'available') fail('MODEL_UNAVAILABLE');
  if (model.capabilities.text === 'unsupported') fail('UNSUPPORTED_CAPABILITY');
}
export function unique(rows: Row[], id: (r: Row) => unknown) {
  const ids = new Set<string>();
  return rows.map((item) => {
    const key = str(id(item));
    if (!key || key.trim() !== key || ids.has(key)) fail('INVALID_RESPONSE');
    ids.add(key);
    return { item, id: key };
  });
}
