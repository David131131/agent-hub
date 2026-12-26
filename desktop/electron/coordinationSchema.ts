import { z } from 'zod';
import { agentIdSchema } from '../../src/core/agentSchema.js';
const taskId = z.string().min(1).max(80);
const task = z
  .object({
    taskId,
    member: agentIdSchema,
    title: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((t) => !/[\x00-\x1f\x7f]/.test(t)),
    sessionId: z.string().uuid().optional(),
    liveInput: z.boolean().optional(),
  })
  .strict();
const choice = z
  .object({
    tasks: z.array(task).min(1).max(2),
    afterFirst: z.boolean(),
    combine: z.boolean(),
    tokenAlert: z.number().int().min(0).max(1_000_000_000).optional(),
    callLimit: z.number().int().min(1).max(12),
    minutes: z.number().int().min(5).max(180),
  })
  .strict();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().uuid();
export const coordinationAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('prepare') }).strict(),
  z.object({ type: z.literal('draft'), revision, choice }).strict(),
  z.object({ type: z.literal('start'), revision, choice }).strict(),
  z.object({ type: z.literal('status'), id }).strict(),
  z.object({ type: z.literal('stop'), id, taskId: taskId.optional() }).strict(),
  z.object({type:z.literal('reassign'), id, taskId, member:agentIdSchema, fingerprint:revision, revision}).strict(),
  z.object({ type: z.literal('repair'), id, taskId }).strict(),
]);
