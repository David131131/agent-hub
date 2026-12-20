import { describe, positive, remote, row, str, support, unique, type Row } from './capabilities.js';
import { fail, LocalModelError } from './errors.js';
import { json, object, optionalJson, type Context } from './http.js';
import type { LocalModelInfo } from './types.js';

function items(data: Row) {
  if (!Array.isArray(data.models)) fail('INVALID_RESPONSE');
  return unique(data.models.map(object), (m) => m.name ?? m.model);
}

export async function ollamaModels(ctx: Context, selected?: string) {
  const tags = items(await json(ctx, '/api/tags')).filter((x) => selected === undefined || x.id === selected);
  if (!tags.length) return [];
  const ps = await optionalJson(ctx, '/api/ps');
  const running = ps ? new Map(items(ps).map(({ id, item }) => [id, item])) : undefined;
  async function inspect({ item, id }: (typeof tags)[number]): Promise<LocalModelInfo> {
    const live = running?.get(id);
    let info: Row = {};
    let missing = false;
    const knownRemote = remote(item, row(live));
    if (!knownRemote) {
      try {
        info = await json(ctx, '/api/show', { model: id });
      } catch (e) {
        // A bad /show response can disable this entry in the picker without
        // hiding the rest. Preserve selected-model and service-wide failures.
        if (!(e instanceof LocalModelError)) throw e;
        const badEntry =
          selected === undefined && ['MODEL_UNAVAILABLE', 'HTTP_ERROR', 'INVALID_RESPONSE'].includes(e.code);
        if (!badEntry && e.code !== 'MODEL_NOT_FOUND') throw e;
        missing = true;
      }
    }
    const details = { ...row(item.details), ...row(info.details) };
    const metadata = row(info.model_info);
    const architecture = str(metadata['general.architecture']);
    const sizeBytes = positive(item.size);
    const format = str(details.format);
    // Cloud stubs can also have a digest and a size. Require real file metadata
    // as well as a matching installed entry, never a tag suffix or name heuristic.
    const local = !!(
      sizeBytes &&
      /^(?:sha256:)?[a-f0-9]{64}$/i.test(str(item.digest) ?? '') &&
      architecture &&
      format &&
      ['gguf', 'safetensors', 'mlx'].includes(format.toLowerCase()) &&
      (!item.model || item.model === id) &&
      (!live?.digest || live.digest === item.digest)
    );
    const source = knownRemote ?? remote(info, details) ?? (local ? 'local' : 'unknown');
    const caps = Array.isArray(info.capabilities) ? info.capabilities : [];
    const supports = (name: string) => (caps.includes(name) ? ('supported' as const) : ('unknown' as const));
    return describe(
      {
        provider: 'ollama',
        id,
        name: id,
        source,
        loaded: running ? !!live : 'unknown',
        availability: missing || item.available === false || info.available === false ? 'unavailable' : 'available',
        sizeBytes,
        format,
        architecture,
        parameterSize: str(details.parameter_size),
        quantization: str(details.quantization_level),
        capabilities: {
          text: caps.includes('embedding') && !caps.includes('completion') ? 'unsupported' : supports('completion'),
          streaming: support(info.streaming),
          vision: supports('vision'),
          toolCalling: supports('tools'),
          structuredOutput: supports('structured_output'),
          contextLength:
            positive(live?.context_length) ?? positive(metadata[architecture + '.context_length']) ?? 'unknown',
        },
      },
      ctx.service,
      str(item.digest),
    );
  }
  const result: LocalModelInfo[] = [];
  let cursor = 0;
  // Bound metadata concurrency and preserve the server's ordering.
  await Promise.all(
    Array.from({ length: Math.min(3, tags.length) }, async () => {
      while (cursor < tags.length) {
        const index = cursor++;
        result[index] = await inspect(tags[index]);
      }
    }),
  );
  return result;
}
