import { fail } from './errors.js';
import { str } from './capabilities.js';
import type { Context } from './http.js';
import { lmStudioModels } from './lmstudio.js';
import { ollamaModels } from './ollama.js';

export async function findModel(ctx: Context, id: string) {
  if (!str(id) || id.trim() !== id) fail('INVALID_REQUEST');
  const [model] = await (ctx.service.provider === 'ollama' ? ollamaModels(ctx, id) : lmStudioModels(ctx, id));
  if (!model || model.availability === 'unavailable') fail('MODEL_NOT_FOUND');
  return model;
}
