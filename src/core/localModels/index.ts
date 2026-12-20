import type {
  LocalModelCapabilities,
  LocalModelInfo,
  LocalModelRef,
  LocalRequestOptions,
  LocalServiceConfig,
  LocalServiceStatus,
} from './types.js';
import { findModel } from './models.js';
import { timed, json } from './http.js';
import { fail, safeError } from './errors.js';
import { str } from './capabilities.js';
import { lmEntries, lmStudioModels } from './lmstudio.js';
import { ollamaModels } from './ollama.js';

export type * from './types.js';
export { LocalModelError } from './errors.js';
export { testLocalModel, runLocalModel, localToolTurn } from './run.js';

export async function detectLocalService(
  service: LocalServiceConfig,
  options: LocalRequestOptions = {},
): Promise<LocalServiceStatus> {
  const start = Date.now();
  const provider = service.provider;
  try {
    const version = await timed(service, options, 3000, async (ctx) => {
      if (provider === 'ollama') {
        const data = await json(ctx, '/api/version');
        const version = str(data.version);
        if (!version || !/^v?\d+\.\d+[\w.+-]*$/.test(version)) fail('INVALID_RESPONSE');
        return version;
      }
      lmEntries(await json(ctx, '/v1/models'));
    });
    return { provider, status: 'online', version, latencyMs: Date.now() - start };
  } catch (error) {
    const { code, message, status } = safeError(error);
    return {
      provider,
      errorCode: code,
      message,
      latencyMs: Date.now() - start,
      status:
        code === 'SERVICE_OFFLINE'
          ? 'offline'
          : code === 'TIMEOUT'
            ? 'timeout'
            : code === 'AUTH_REQUIRED'
              ? 'unauthorized'
              : code === 'INVALID_RESPONSE' || status === 404
                ? 'incompatible'
                : 'error',
    };
  }
}

export function listLocalModels(
  service: LocalServiceConfig,
  options: LocalRequestOptions = {},
): Promise<LocalModelInfo[]> {
  return timed(service, options, 10000, (ctx) =>
    ctx.service.provider === 'ollama' ? ollamaModels(ctx) : lmStudioModels(ctx),
  );
}

// Inspect only the selected model. A catalog refresh may involve unrelated,
// slow or broken models and must not decide whether this one is ready.
export function getLocalModelInfo(
  model: LocalModelRef,
  options: LocalRequestOptions = {},
): Promise<LocalModelInfo> {
  return timed(model.service, options, 10000, (ctx) => findModel(ctx, model.modelId));
}

export async function getLocalModelCapabilities(
  model: LocalModelRef,
  options: LocalRequestOptions = {},
): Promise<LocalModelCapabilities> {
  return (await getLocalModelInfo(model, options)).capabilities;
}
