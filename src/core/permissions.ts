import { assistedRun, type Ask, type Interaction } from './assistance.js';
import type { AgentAdapter } from './adapters/base.js';
import type { AgentId, AgentRunOptions } from './types.js';

export const PERMISSION_MODES = ['ask', 'auto', 'full'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export type ApprovalRequest =
  | { kind: 'worker'; agent: AgentId; title: string; detail: string; cwd: string }
  | { kind: 'check'; title: string; detail: string; cwd: string };
export type Approve = (request: ApprovalRequest, signal?: AbortSignal) => Promise<boolean>;

// A runtime capability, never read from the repository, plan, model or saved chat.
export type WorkerPolicy = ({ mode: 'auto' | 'full' } | { mode: 'ask'; approve: Approve }) & { assist?: Ask };
export class ApprovalDenied extends Error {
  constructor() {
    super('你已拒绝本次操作，未启动执行。');
  }
}

export async function runWorker(
  policy: WorkerPolicy | undefined,
  adapter: AgentAdapter,
  action: {
    title: string;
    detail: string;
    taskId?: string;
    restored?: Interaction;
    controlled?: boolean;
    beforeDispatch?: () => Promise<void>;
  },
  prompt: string,
  options: Omit<AgentRunOptions, 'mode' | 'workerAccess'>,
) {
  const { signal, cwd } = options;
  const { title, detail, taskId, restored } = action;
  return assistedRun(
    adapter,
    prompt,
    {
      ...options,
      mode: 'worker',
      workerAccess: policy?.mode === 'ask' ? 'auto' : policy?.mode,
    },
    { title, taskId },
    policy?.assist,
    async (text, opts) => {
      signal?.throwIfAborted();
      if (policy?.mode === 'ask') {
        const allowed = await policy.approve({ kind: 'worker', agent: adapter.id, cwd, title, detail }, signal);
        signal?.throwIfAborted();
        if (!allowed) throw new ApprovalDenied();
      }
      if (action.beforeDispatch) {
        await action.beforeDispatch();
        signal?.throwIfAborted();
      }
      return adapter.run(text, opts);
    },
    restored,
    action.controlled,
  );
}

// Explicit desktop presets replace free-form flags. Standalone CLI jobs retain
// their configured arguments. Read-only turns and isolated media cannot inherit full access.
export function workerAccess(opts: AgentRunOptions) {
  return opts.mode === 'worker' && !opts.isolatedMedia ? opts.workerAccess : undefined;
}
