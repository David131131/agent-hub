import { z } from 'zod';

const key = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().min(1).max(255).refine(v => !/[\\/\x00-\x1f]/.test(v));
const file = z.object({
  name,
  bytes: z.instanceof(Uint8Array).refine(b => b.byteLength > 0 && b.byteLength <= 20 * 1024 * 1024),
}).strict();
export const referenceUploads = z.array(file).min(1).max(5)
  .refine(files => files.reduce((size, f) => size + f.bytes.byteLength, 0) <= 32 * 1024 * 1024);
export const referencePin = z.object({
  id: z.string().regex(/^[a-f0-9-]{36}\.[a-z0-9]{1,8}$/),
  name,
  size: z.number().int().positive().max(20 * 1024 * 1024),
  kind: z.enum(['image', 'audio', 'video', 'document', 'text', 'model']),
  source: z.string().max(512).optional(),
  scope: z.enum(['project', 'chat']),
  conversationId: z.string().uuid().optional(),
  revision: key,
  // The picker returns a ReferenceItem. Its presentation fields are never
  // used to select the file or as inputs to an agent.
  created: z.number().finite().optional(),
  conversation: z.string().max(500).optional(),
}).strict().refine(p => p.scope === 'chat' ? !!p.conversationId : !p.conversationId);
export const referenceCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list'), projectKey: key, scope: z.enum(['project', 'chat']),
    query: z.string().max(200).optional(), offset: z.number().int().min(0).max(1_000_000).optional() }).strict(),
  z.object({ type: z.literal('add'), projectKey: key, files: referenceUploads }).strict(),
  z.object({ type: z.literal('read'), projectKey: key, pin: referencePin }).strict(),
  z.object({ type: z.literal('keep'), projectKey: key, pin: referencePin }).strict(),
  z.object({ type: z.literal('remove'), projectKey: key, pin: referencePin }).strict(),
]);
