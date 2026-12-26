import { z } from 'zod';
import { agentIdSchema } from '../../../src/core/agentSchema.js';

const count = z.number().int().safe().nonnegative();
export const goalPolicy = z
  .object({
    mode: z.enum(['confirm', 'smart', 'auto']),
    repairs: count.max(2),
    handoffs: count.max(1),
    adjustments: count.max(3),
    backups: z.array(agentIdSchema).max(3),
  })
  .strict()
  .refine(
    (p) => new Set(p.backups).size === p.backups.length && !!p.handoffs === !!p.backups.length,
    '请核对接手成员与次数。',
  );
export const goalAction = z
  .object({
    type: z.literal('goal'),
    id: z.string().uuid(),
    revision: count,
    action: z.enum(['pause', 'takeover', 'resume', 'recover', 'stop']),
  })
  .strict();
export const inboxAction = z.union([
  z.object({ type: z.literal('list') }).strict(),
  z.object({ type: z.literal('mute'), muted: z.boolean() }).strict(),
  z.object({ type: z.enum(['snooze', 'dismiss']), id: z.string().uuid() }).strict(),
]);
export const backupMember = z.object({
  id: agentIdSchema,
  label: z.string().min(1).max(256),
  engine: z.enum(['native', 'hub']),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  resume: z.enum(['native', 'history']),
});
export const progressSchema = z.object({
  revision: count,
  state: z.enum(['running', 'pausing', 'paused', 'waiting', 'interrupted', 'review', 'stopped', 'failed']),
  current: count.max(7),
  done: z.array(z.string().min(1).max(256)).max(8),
  repairs: count.max(2),
  handoffs: count.max(1),
  adjustments: count.max(3),
  reason: z.string().max(1000),
  decision: z.enum(['stage', 'repair', 'handoff', 'unchecked', 'blocked', 'budget']).optional(),
  canResume: z.boolean().optional(),
  canRecover: z.boolean().optional(),
  events: z
    .array(
      z.object({
        at: count,
        kind: z.enum([
          'start',
          'stage',
          'repair',
          'handoff',
          'pause',
          'resume',
          'wait',
          'stop',
          'review',
          'recover',
          'decision',
        ]),
        taskId: z.string().max(256).optional(),
        member: agentIdSchema.optional(),
        sessionId: z.string().uuid().optional(),
        roundId: z.string().max(80).optional(),
        head: z.string().max(64).optional(),
        message: z.string().max(1000),
      }),
    )
    .max(80),
});
