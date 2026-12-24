import { providerId, type AgentId, type ProviderId } from './registry.js';

// Account credentials are shared by named members of one provider. Do not
// serialize ordinary workers with each other or occupy budget while waiting.
const workers = new Map<ProviderId, number>();
const consulting = new Set<ProviderId>();
const projects = new Set<string>();
const waiting = new Set<() => void>();

function wake() {
  for (const check of [...waiting]) check();
}
function whenFree(free: () => boolean, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function check() {
      if (!signal?.aborted && !free()) return;
      waiting.delete(check);
      signal?.removeEventListener('abort', check);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    }
    waiting.add(check);
    signal?.addEventListener('abort', check, { once: true });
    check();
  });
}

// Reserve priority for jobs that started while a consultation was in flight.
// The fast path remains synchronous for all existing jobs.
export function workerSlot(agent: AgentId, signal?: AbortSignal) {
  const provider = providerId(agent);
  workers.set(provider, (workers.get(provider) ?? 0) + 1);
  const release = () => {
    const left = workers.get(provider)! - 1;
    if (left) workers.set(provider, left);
    else workers.delete(provider);
    wake();
  };
  const ready = consulting.has(provider) ? whenFree(() => !consulting.has(provider), signal) : undefined;
  return { ready, release };
}

// Wait before entering the meter. In particular, do not take project capacity
// while a consultation owns this provider. Acquiring the worker reservation
// synchronously protects the async post-queue checks from a new consultation.
export async function withWorkerCapacity<T>(
  agent: AgentId,
  signal: AbortSignal,
  blocked: () => string | undefined,
  queued: ((why: string) => void) | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const provider = providerId(agent);
  const reason = () => (consulting.has(provider) ? '同一账号正在咨询，等待成员执行' : blocked());
  let previous: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const why = reason();
    if (!why) break;
    if (previous !== why) queued?.(why);
    previous = why;
    // A queue can outlive the consultation which first blocked it.
    await whenFree(() => reason() !== why, signal);
  }
  const slot = workerSlot(agent, signal);
  try {
    return await run();
  } finally {
    slot.release();
  }
}

export async function withConsultationSlot(
  key: string,
  agent: AgentId,
  signal: AbortSignal,
  queued: (why: string) => void,
  run: () => Promise<void>,
) {
  const provider = providerId(agent);
  const free = () => !projects.has(key) && !consulting.has(provider) && !workers.has(provider);
  while (!free()) {
    signal.throwIfAborted();
    queued(projects.has(key) ? '等待本项目的上一条咨询结束' : '同一账号正在工作，等待可用名额');
    await whenFree(free, signal);
  }
  signal.throwIfAborted();
  projects.add(key);
  consulting.add(provider);
  try {
    await run();
  } finally {
    projects.delete(key);
    consulting.delete(provider);
    wake();
  }
}
