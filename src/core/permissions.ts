import type { Upload } from './mediaTypes.js';
import { withReferences } from './references/index.js';
import { assistedRun, type Ask, type Interaction } from './assistance.js';
import type { AgentAdapter } from './adapters/base.js';
import { canHostHub } from './registry.js';
import type { AgentId, AgentRunOptions } from './types.js';

export { PERMISSION_MODES, type PermissionMode } from './permissionModes.js';
export type ApprovalRequest =
  | { kind: 'worker'; material?: 'image' | 'reference' | 'music'; agent: AgentId; title: string; detail: string; cwd: string }
  | { kind: 'tool'; agent: AgentId; title: string; detail: string; cwd: string }
  | { kind: 'check'; title: string; detail: string; cwd: string; askSeparately?: () => void };
export type Approve = (request: ApprovalRequest, signal?: AbortSignal) => Promise<boolean>;

// A runtime capability, never read from the repository, plan, model or saved chat.
export type WorkerPolicy = ({ mode: 'auto' | 'full'; approve?: Approve } | { mode: 'ask'; approve: Approve }) & { assist?: Ask };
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
    /** Set only by the desktop executor for isolated task/repair checkouts. */
    isolatedProject?: string;
    restored?: Interaction;
    controlled?: boolean;
    boundSession?: 'native' | 'history';
    beforeDispatch?: () => Promise<void>;
    /** Host-only and single-turn. File bodies and temporary paths never enter a saved task. */
    allowResources?: boolean;
    shareIdenticalPictures?: boolean;
    references?: (agent: AgentId, signal?: AbortSignal) => Promise<Upload[]>;
  },
  prompt: string,
  options: Omit<AgentRunOptions, 'mode' | 'workerAccess'>,
) {
  const { signal, cwd } = options;
  const { title, detail, taskId, restored } = action;
  let references = action.references;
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
      const invoke = async (body: string, options: AgentRunOptions) => {
        if (action.beforeDispatch) await action.beforeDispatch();
        signal?.throwIfAborted();
        if (canHostHub(adapter.id)) {
          if (!action.isolatedProject || !policy)
            throw Error('Hub 执行需要项目授权和隔离副本。请使用快照或 Git 隔离执行。');
          const { runHubWorker } = await import('./engine/dispatch.js');
          return runHubWorker(action.isolatedProject, adapter.id, policy, body, options);
        }
        return adapter.run(body, options);
      };
      if (!references) return invoke(text, opts);
      const load = references;
      references = undefined; // Assistance and native continuation must not resend old file bodies.
      const files = await load(adapter.id, signal);
      signal?.throwIfAborted();
      if (!files.length) return invoke(text, opts);
      return withReferences(adapter.id, files, signal, (context, images, referenceFiles) =>
        invoke(text + context, { ...opts, images, referenceFiles }),
        !!action.isolatedProject && !!policy && !!action.allowResources,
        !!action.isolatedProject && !!policy && !!action.shareIdenticalPictures);
    },
    restored,
    action.controlled,
    action.boundSession,
  );
}

// Explicit desktop presets replace free-form flags. Standalone CLI jobs retain
// their configured arguments. Read-only turns and isolated media cannot inherit full access.
export function workerAccess(opts: AgentRunOptions) {
  return opts.mode === 'worker' && !opts.isolatedMedia ? opts.workerAccess : undefined;
}
