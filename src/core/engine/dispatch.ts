import type { AgentId, AgentRunOptions } from '../types.js';
import type { WorkerPolicy } from '../permissions.js';
import { projectKey, assertProject } from '../projectIdentity.js';
import { loadConfig } from '../config.js';
import { meterTurn } from '../usageStore.js';
import { engineTarget, type EngineTarget } from './grants.js';
import { checkTarget } from './verification.js';
import type { Turn } from './protocol.js';
import { compatibleToolTurn } from './compatibleTurn.js';
import { localToolTurn } from '../localModels/index.js';
import { createToolSession, hubTools } from '../hubTools/index.js';
import { runHubLoop } from './loop.js';

export function createTurn(target: EngineTarget): Turn {
  const { provider, endpoint, model, port } = target;
  if (provider === 'compatible' && endpoint) return (request) => compatibleToolTurn(model, endpoint, request);
  if ((provider === 'ollama' || provider === 'lmstudio') && port)
    return (request) => localToolTurn({ service: { provider, port }, modelId: model }, request);
  throw Error('当前连接没有可用的 Hub 执行引擎。');
}

export async function runHubWorker(
  dir: string,
  agent: AgentId,
  policy: WorkerPolicy,
  prompt: string,
  opts: AgentRunOptions,
) {
  const key = projectKey(dir),
    workKey = projectKey(opts.cwd);
  const tag = opts.usageTag;
  if (
    key === workKey ||
    opts.mode !== 'worker' ||
    !tag?.runId ||
    !['task', 'repair'].includes(tag.kind) ||
    opts.referenceFiles !== undefined ||
    opts.images?.length ||
    opts.isolatedMedia ||
    opts.resumeId
  )
    throw Error('Hub 工具仅能在已确认的隔离任务或修复副本中使用。');
  const config=loadConfig(dir);
  const target = engineTarget(config, agent);
  const validate = () => {
    opts.signal?.throwIfAborted();
    assertProject(opts.cwd, workKey);
    checkTarget(dir, key, target, true);
  };
  validate();
  const model = createTurn(target);
  // Host-only phase information. It is never a tool argument or a model setting.
  let changed = false;
  let afterCheck = false;
  const turn: Turn = (request) => {
    validate();
    const contextChars = {
      ...tag.contextChars,
      prompt: request.messages.find(m => m.role === 'user')?.content.length,
      system: request.messages.find(m => m.role === 'system')?.content.length,
      references: request.messages.reduce((n, m) => n + (m.role === 'tool' ? m.content.length : 0), 0),
    };
    return meterTurn(dir, agent, { ...tag, contextChars, ...(afterCheck ? {afterHubCheck:true as const} : {}) }, request.signal, () => model(request), async () => {
      validate();
      await opts.recheckAfterQueue?.();
    });
  };
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    ...(opts.signal ? [opts.signal] : []),
    AbortSignal.timeout(opts.timeoutMs ?? 1800000),
  ]);
  const session = createToolSession({
    cwd: opts.cwd,
    signal,
    mode: policy.mode,
    approve: async (request) => {
      signal.throwIfAborted();
      validate();
      const approved = await policy.approve?.({ ...request, kind: 'tool', agent }, signal);
      signal.throwIfAborted();
      validate();
      return approved === true;
    },
  });
  try {
    return await runHubLoop(
      prompt,
      { ...opts, signal },
      {
        turn,
        tools: hubTools,
        compact: config.verification.enabled && ['smart','economy'].includes(config.verification.mode ?? 'smart'),
        execute: async (call, stepSignal) => {
          validate();
          stepSignal.throwIfAborted();
          const cancel = () => controller.abort();
          stepSignal.addEventListener('abort', cancel, { once: true });
          try {
            const result = await session.execute(call);
            if (result.ok && (call.name === 'create_file' || call.name === 'edit_file')) changed = true;
            if (changed && call.name === 'run_check' && result.checkCompleted) afterCheck = true;
            return result;
          } finally {
            stepSignal.removeEventListener('abort', cancel);
          }
        },
      },
    );
  } finally {
    controller.abort();
  }
}
