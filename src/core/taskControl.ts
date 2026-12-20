import { z } from 'zod';
import { isAgentId, type AgentId } from './registry.js';

export const taskCommandSchema = z.object({
  runId: z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/),
  taskId: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u),
  token: z.string().uuid(),
  action: z.enum(['pause', 'resume', 'stop', 'retry', 'handoff']),
  agent: z.custom<AgentId>(isAgentId).optional(),
}).strict().refine((c) => (c.action === 'handoff') === (c.agent !== undefined));

export type TaskCommand = z.infer<typeof taskCommandSchema>;
export type TaskAction = TaskCommand['action'];
export interface TaskIssue {
  kind: 'login' | 'dependency' | 'network' | 'quota' | 'offline' | 'permission' | 'budget' | 'conflict' | 'failure';
  title: string;
  detail: string;
}
export interface TaskControlState {
  runId: string;
  taskId: string;
  token: string;
  agent: AgentId;
  phase: 'running' | 'pausing' | 'paused' | 'blocked' | 'stopping' | 'disabled';
  actions: TaskAction[];
  targets: { agent: AgentId; model?: string; service?: string }[];
  reason?: string;
  issue?: TaskIssue;
}

/** Used only to close a pending assistance card when the same user acted on the board. */
export class TaskControlDecision extends Error {
  readonly summary: string;

  constructor(readonly action: 'resume' | 'retry' | 'handoff', readonly agent: AgentId) {
    const summary = action === 'handoff' ? '已选择交接给 ' + agent : action === 'retry' ? '已选择重试此项' : '已选择继续此项';
    super(summary);
    this.summary = summary;
  }
}

/** Runtime only. Each command belongs to a single run, task and displayed set of actions. */
export class TaskControls {
  private readonly offers = new Map<string, (command: TaskCommand) => void>();

  dispatch(command: TaskCommand): void {
    const parsed = taskCommandSchema.safeParse(command);
    const execute = parsed.success && this.offers.get(parsed.data.token);
    if (!parsed.success || !execute) throw new Error('该任务操作已失效，请查看最新状态。');
    execute(parsed.data);
  }

  /** The executor owns registration. Do not expose this method to the renderer. */
  offer(
    input: Omit<TaskControlState, 'token'>,
    accept: (command: TaskCommand) => void,
  ): { control: TaskControlState; revoke: () => void } {
    const token = crypto.randomUUID();
    const revoke = () => { this.offers.delete(token); };
    const { runId, taskId } = input;
    const actions = new Set(input.actions);
    const targets = new Set(input.targets.map((t) => t.agent));
    let submitting = false;
    if (actions.size) this.offers.set(token, (command) => {
      if (submitting || command.runId !== runId || command.taskId !== taskId || !actions.has(command.action) ||
          (command.agent && !targets.has(command.agent))) {
        throw new Error('此操作或接收方不适用于当前任务。');
      }
      submitting = true;
      try {
        accept(command);
        revoke();
      } finally {
        submitting = false;
      }
    });
    return { control: { ...input, token }, revoke };
  }
}
