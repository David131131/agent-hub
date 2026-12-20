import { agentIdSchema } from './agentSchema.js';
import { z } from 'zod';
import { AGENT_IDS, TASK_TYPES, type Plan, type PlannedTask, type TaskType } from './types.js';

/** Shared lead output schema. Codex strict mode requires every object to list every property in required. */
export function leadReplySchema(enabled: readonly string[] = AGENT_IDS): Record<string, unknown> {
  if (!enabled.length) return {
    type: 'object', additionalProperties: false,
    properties: { reply: { type: 'string' }, plan: { type: 'null' } },
    required: ['reply', 'plan'],
  };
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      reply: { type: 'string', description: 'What you say to the user, in their language.' },
      plan: {
        description: 'A plan to execute now, or null when you are only talking.',
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              goal: { type: 'string' },
              summary: { type: 'string' },
              tasks: {
                type: 'array',
                minItems: 1,
                maxItems: 8,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string' },
                    title: { type: 'string' },
                    type: { type: 'string', enum: [...TASK_TYPES] },
                    agent: { anyOf: [{ type: 'null' }, { type: 'string', enum: [...enabled] }] },
                    instructions: { type: 'string' },
                    dependsOn: { type: 'array', items: { type: 'string' } },
                    acceptance: { type: 'string' },
                  },
                  required: ['id', 'title', 'type', 'agent', 'instructions', 'dependsOn', 'acceptance'],
                },
              },
            },
            required: ['goal', 'summary', 'tasks'],
          },
        ],
      },
    },
    required: ['reply', 'plan'],
  };
}
export const LEAD_REPLY_SCHEMA = leadReplySchema();

const TaskInput = z.object({
  id: z.coerce
    .string()
    .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u, '任务 ID 只能包含字母、数字、点、下划线和短横线')
    .refine(
      (id) =>
        !['_delivery', '_source.git-copy', 'delivery.patch'].includes(id.toLowerCase()) &&
        !id.includes('..') &&
        !id.endsWith('.') &&
        !id.endsWith('.lock'),
      '任务 ID 无效',
    ),
  title: z.string().min(1),
  type: z.string().default('general'),
  agent: agentIdSchema.optional().catch(undefined),
  instructions: z.string().min(1),
  dependsOn: z.array(z.coerce.string()).default([]),
  acceptance: z.string().optional(),
});

const PlanInput = z.object({
  goal: z.string().default(''),
  summary: z.string().default(''),
  tasks: z.array(TaskInput).min(1).max(8),
});

export interface NormalizeResult {
  plan: Plan | null;
  errors: string[];
}

/** Validate a plan from the model and make it safe to execute (known types, real deps, no cycles). */
export function normalizePlan(raw: unknown): NormalizeResult {
  const parsed = PlanInput.safeParse(raw);
  if (!parsed.success) {
    return { plan: null, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  }
  const errors: string[] = [];
  const seen = new Set<string>();
  const filenames = new Set<string>();
  const tasks: PlannedTask[] = [];
  for (const t of parsed.data.tasks) {
    const key = t.id.normalize('NFC').toLowerCase();
    if (filenames.has(key)) {
      errors.push(`任务 id 重复：${t.id}`);
      continue;
    }
    filenames.add(key);
    seen.add(t.id);
    const type = (TASK_TYPES as readonly string[]).includes(t.type) ? (t.type as TaskType) : 'general';
    tasks.push({ ...t, type });
  }
  for (const t of tasks) {
    const missing = t.dependsOn.filter((d) => !seen.has(d));
    if (missing.length) errors.push(`任务 ${t.id} 依赖了不存在的任务：${missing.join(', ')}`);
    if (t.dependsOn.includes(t.id)) errors.push(`任务 ${t.id} 依赖了自己`);
  }
  if (!errors.length) {
    try {
      planWaves({ goal: '', summary: '', tasks });
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (errors.length) return { plan: null, errors };
  return { plan: { goal: parsed.data.goal, summary: parsed.data.summary, tasks }, errors };
}

/**
 * Group tasks into waves: every task in a wave depends only on tasks in earlier waves,
 * so a wave's tasks can run at the same time. Order inside a wave follows the plan.
 */
export function planWaves(plan: Plan): PlannedTask[][] {
  const remaining = new Map(plan.tasks.map((t) => [t.id, t]));
  const done = new Set<string>();
  const waves: PlannedTask[][] = [];
  while (remaining.size) {
    const wave = [...remaining.values()].filter((t) => t.dependsOn.every((d) => done.has(d)));
    if (!wave.length) throw new Error(`任务之间有循环依赖：${[...remaining.keys()].join(', ')}`);
    for (const t of wave) {
      remaining.delete(t.id);
    }
    wave.forEach((t) => done.add(t.id));
    waves.push(wave);
  }
  return waves;
}
