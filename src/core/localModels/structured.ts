import { isDeepStrictEqual } from 'node:util';
import { fail } from './errors.js';
import { row, type Row } from './capabilities.js';

// Support the closed schemas used by Agent Hub's plans and review responses.
// Do not resolve external references or silently ignore validation constraints.
const fields = new Set([
  'type',
  'properties',
  'items',
  'required',
  'additionalProperties',
  'enum',
  'const',
  'anyOf',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'description',
  'title',
  '$schema',
]);
const types = ['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'];

export function checkSchema(schema: Row, depth = 0) {
  if (depth > 24 || row(schema) !== schema || Object.keys(schema).some((k) => !fields.has(k)))
    fail('UNSUPPORTED_CAPABILITY');
  if (schema.type !== undefined && !types.includes(String(schema.type))) fail('INVALID_REQUEST');
  const check = (child: unknown) => checkSchema(child as Row, depth + 1);
  if (schema.properties !== undefined) {
    if (row(schema.properties) !== schema.properties) fail('INVALID_REQUEST');
    Object.values(schema.properties as Row).forEach(check);
  }
  if (schema.items !== undefined) check(schema.items);
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf) || !schema.anyOf.length) fail('INVALID_REQUEST');
    schema.anyOf.forEach(check);
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((x) => typeof x !== 'string'))
  )
    fail('INVALID_REQUEST');
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) fail('INVALID_REQUEST');
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
    fail('UNSUPPORTED_CAPABILITY');
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']) {
    if (schema[key] !== undefined && !Number.isFinite(schema[key])) fail('INVALID_REQUEST');
  }
}

function matches(v: unknown, s: Row): boolean {
  if (Array.isArray(s.anyOf) && !s.anyOf.some((sub) => matches(v, sub))) return false;
  if (Array.isArray(s.enum) && !s.enum.some((x) => isDeepStrictEqual(x, v))) return false;
  if (Object.hasOwn(s, 'const') && !isDeepStrictEqual(s.const, v)) return false;
  const kind = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  if (s.type !== undefined && s.type !== kind && !(s.type === 'integer' && Number.isSafeInteger(v))) return false;
  const within = (n: number, low: unknown, high: unknown) =>
    (typeof low !== 'number' || n >= low) && (typeof high !== 'number' || n <= high);
  if (typeof v === 'number') return Number.isFinite(v) && within(v, s.minimum, s.maximum);
  if (typeof v === 'string') return within([...v].length, s.minLength, s.maxLength);
  if (Array.isArray(v))
    return within(v.length, s.minItems, s.maxItems) && (!s.items || v.every((x) => matches(x, s.items as Row)));
  if (v && typeof v === 'object') {
    const props = row(s.properties);
    if (Array.isArray(s.required) && s.required.some((k) => !Object.hasOwn(v, k))) return false;
    return Object.entries(v).every(([k, x]) =>
      Object.hasOwn(props, k) ? matches(x, props[k] as Row) : s.additionalProperties !== false,
    );
  }
  return true;
}
export function structured(text: string, schema?: Row): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('INVALID_STRUCTURED_OUTPUT');
  }
  if (schema && !matches(value, schema)) fail('INVALID_STRUCTURED_OUTPUT');
  return value;
}
