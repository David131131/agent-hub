import { z } from 'zod';
import { isAgentId } from './registry.js';

export const agentIdSchema = z.string().refine(isAgentId, '未注册的 Agent 或无效的成员名');
export const enabledAgentsSchema = z
  .array(agentIdSchema)
  .nonempty()
  .max(24)
  .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, '团队成员不能重复');
