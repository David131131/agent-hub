import { describe, positive, remote, row, str, support, unique, type Row } from './capabilities.js';
import { fail } from './errors.js';
import { json, object, optionalJson, type Context } from './http.js';
import { localLmStudio } from './lmLink.js';

export function lmEntries(data: Row) {
  if (!Array.isArray(data.data)) fail('INVALID_RESPONSE');
  return unique(data.data.map(object), (m) => m.id);
}
export async function lmStudioModels(ctx: Context, selected?: string) {
  const entries = lmEntries(await json(ctx, '/v1/models')).filter((e) => selected === undefined || e.id === selected);
  if (!entries.length) return [];
  const native = await optionalJson(ctx, '/api/v1/models');
  const lookup = new Map<string, { meta: Row; instance?: Row } | null>();
  if (native) {
    if (!Array.isArray(native.models)) fail('INVALID_RESPONSE');
    for (const m of native.models) {
      const meta = object(m);
      function add(id: unknown, instance?: Row) {
        const key = str(id);
        if (!key) return;
        if (lookup.has(key) && lookup.get(key)?.meta !== meta) lookup.set(key, null);
        else lookup.set(key, { meta, instance });
      }
      add(meta.key);
      if (Array.isArray(meta.loaded_instances))
        for (const instance of meta.loaded_instances) add(row(instance).id, instance);
    }
  }
  const local = !!lookup.size && (await localLmStudio(ctx));
  return entries.map(({ item, id }) => {
    const match = lookup.get(id);
    const meta = match?.meta ?? {};
    const instance = match?.instance;
    const caps = row(meta.capabilities);
    const sizeBytes = positive(meta.size_bytes);
    const format = str(meta.format);
    const instances = Array.isArray(meta.loaded_instances) ? meta.loaded_instances.map(object) : [];
    const source =
      remote(item, meta, ...instances) ??
      (local && sizeBytes && format && ['gguf', 'mlx'].includes(format.toLowerCase()) && meta.type === 'llm'
        ? 'local'
        : 'unknown');
    const nonChat = meta.type === 'embedding' || meta.type === 'decision';
    const current = instance ?? (instances.length === 1 ? instances[0] : undefined);
    return describe(
      {
        provider: 'lmstudio',
        id,
        name: str(meta.display_name) ?? id,
        source,
        availability: item.available === false || meta.available === false ? 'unavailable' : 'available',
        loaded: Array.isArray(meta.loaded_instances) ? instances.length > 0 : 'unknown',
        parameterSize: str(meta.params_string),
        sizeBytes,
        format,
        architecture: str(meta.architecture),
        quantization: str(row(meta.quantization).name),
        capabilities: {
          text: nonChat ? 'unsupported' : meta.type === 'llm' ? 'supported' : 'unknown',
          vision: support(caps.vision),
          streaming: support(caps.streaming),
          toolCalling: support(caps.trained_for_tool_use),
          structuredOutput: support(caps.structured_output),
          contextLength:
            positive(row(current?.config).context_length) ?? positive(meta.max_context_length) ?? 'unknown',
        },
      },
      ctx.service,
      str(meta.selected_variant) ?? str(meta.key),
    );
  });
}
