import { z } from 'zod';
import { agentIdSchema } from '../../src/core/agentSchema.js';
import type { Delivery } from '../../src/core/delivery.js';

const checkFields = z.object({
  name: z.string(),
  state: z.enum(['passed', 'failed', 'existing', 'skipped']),
  detail: z.string().optional(),
  durationMs: z.number().optional(),
});

// Board, chat and history all render DeliveryReport. Validate each persisted
// source before displaying it, without rewriting old reports or dropping extra fields.
export const deliveryFields = z.object({
  outcome: z.enum(['completed', 'partial', 'failed', 'cancelled', 'interrupted', 'pending', 'discarded', 'reverted']),
  published: z.boolean().optional(),
  localReport: z.boolean().optional(),
  error: z.string().optional(),
  cleanupWarning: z.string().optional(),
  candidate: z.string().optional(),
  candidateDir: z.string().optional(),
  undoKey: z.string().optional(),
  comparison: z.object({
    mode: z.enum(['worktree', 'snapshot']),
    base: z.string(),
    head: z.string(),
    incomplete: z.boolean().optional(),
  }).optional(),
  recovery: z.object({
    beforeFiles: z.array(z.string()),
    undoFiles: z.array(z.string()),
    incomplete: z.boolean().optional(),
  }).optional(),
  reviewTaskIds: z.array(z.string()).optional(),
  verification: z.object({
    status: z.enum(['passed', 'failed', 'unverified', 'cancelled']),
    files: z.array(z.string()),
    checks: z.array(checkFields),
    baseline: z.array(checkFields),
    repairs: z.array(z.object({ agent: agentIdSchema, errors: z.array(z.string()), error: z.string().optional() })),
    added: z.number().optional(),
    removed: z.number().optional(),
  }),
} satisfies Record<keyof Delivery, z.ZodTypeAny>);
