import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { withWorkerCapacity } from '../../consultationSlots.js';
import { assertProject, projectKey } from '../../projectIdentity.js';
import { canHostHub, providerId, supportsRole, type AgentId } from '../../registry.js';
import type { AgentRunOptions } from '../../types.js';

export interface NativeSlot {
  projectKey: string;
  sessionId: string;
  requestId: string;
  member: AgentId;
  cwd: string;
  signal: AbortSignal;
  concurrency: number;
  parallelWorkers: boolean;
  resumeId?: string;
  handoff?: boolean;
  queued?: (why: string) => void;
}

interface Reservation extends NativeSlot {
  directory: string;
  checkout: string;
  owner: string;
  thread?: string;
  running: boolean;
  sent: boolean;
}

const reservations = new Set<Reservation>();
// Keep the existing runNativeTurn signature. The async context belongs to a
// single authorized invocation, including after any queued validation awaits.
const current = new AsyncLocalStorage<Reservation>();
// A bounded second line of defence against two CLIs returning one thread.
// Durable ownership on restart is verified by the host before scheduling.
const owners = new Map<string, string>();
function threadKey(member: AgentId, id: string) {
  return providerId(member) + ':' + id.toLowerCase();
}
function checkOwner(key: string, owner: string) {
  const known = owners.get(key);
  if (known !== undefined && known !== owner) throw Error('原生线程已绑定其他工作会话，已停止。');
}

export function claimThread(id: string) {
  const slot = current.getStore();
  if (!slot) return;
  const key = threadKey(slot.member, id);
  checkOwner(key, slot.owner);
  if (!slot.resumeId && slot.thread !== key && owners.has(key)) throw Error('新调用返回了旧原生线程，已停止。');
  for (const other of reservations) {
    if (other !== slot && other.thread === key) throw Error('原生线程与另一工作会话冲突，已停止。');
  }
  slot.thread = key;
  owners.delete(key);
  owners.set(key, slot.owner);
  if (owners.size > 1024) owners.delete(owners.keys().next().value!);
}

export function beginDispatch(member: AgentId, requestId: string, options: AgentRunOptions) {
  const slot = current.getStore();
  if (!slot) return; // v0.8.5 standalone calls
  if (
    !slot.running ||
    slot.sent ||
    member !== slot.member ||
    requestId !== slot.requestId ||
    options.resumeId !== slot.resumeId ||
    options.signal !== slot.signal ||
    options.cwd !== slot.cwd
  )
    throw Error('派发信息与本轮工作不一致，未启动成员。');
  assertProject(options.cwd, slot.checkout);
  slot.sent = true;
  if (slot.resumeId) claimThread(slot.resumeId);
}

function blocked(slot: Reservation) {
  let count = 0,
    limit = slot.concurrency;
  for (const other of reservations) {
    if (!other.running) continue;
    if (other.projectKey === slot.projectKey) {
      count++;
      limit = Math.min(limit, other.concurrency);
    }
    if (providerId(other.member) === providerId(slot.member) && (!slot.parallelWorkers || !other.parallelWorkers))
      return '同一账号不允许并行，等待成员执行';
  }
  if (count >= limit) return '已达到项目并发上限，等待成员执行';
}

function reserve(input: NativeSlot, hub: boolean): Reservation {
  const { projectKey: key, member, sessionId, requestId, cwd, concurrency, resumeId } = input;
  if (
    !key.trim() ||
    !sessionId.trim() ||
    !requestId.trim() ||
    (hub ? !canHostHub(member) || resumeId !== undefined : !supportsRole(member, 'worker')) ||
    !isAbsolute(cwd) ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 8 ||
    typeof input.parallelWorkers !== 'boolean'
  )
    throw Error('缺少有效的工作会话或并发配置。');
  if (input.handoff && resumeId !== undefined) throw Error('交接首轮必须使用独立原生会话，不能沿用来源线程。');
  const path = realpathSync.native(cwd);
  const directory = (process.platform === 'win32' ? path.toLowerCase() : path) + (path.endsWith(sep) ? '' : sep);
  const checkout = projectKey(cwd);
  const owner = JSON.stringify([key, sessionId, member, checkout]);
  const thread = resumeId === undefined ? undefined : threadKey(member, resumeId);
  if (thread) checkOwner(thread, owner);
  for (const other of reservations) {
    if (other.projectKey === key && (sessionId === other.sessionId || requestId === other.requestId))
      throw Error('本工作会话或请求已在执行或排队。');
    if (directory.startsWith(other.directory) || other.directory.startsWith(directory) || checkout === other.checkout)
      throw Error('工作目录已被占用，请使用独立候选目录。');
    if (thread && thread === other.thread) throw Error('该原生线程已在执行或排队。');
  }
  return { ...input, directory, checkout, owner, thread, running: false, sent: false };
}

// A queued request holds its identities, never a worker or budget. Releasing
// on abort alone would let a second process start before the first has exited.
export function withNativeSlot<T>(input: NativeSlot, run: () => Promise<T>): Promise<T> {
  return schedule(input, run, false);
}

// Share capacity with an explicitly enabled Hub worker, never a thread or transport.
export function withHubCapacity<T>(input: Omit<NativeSlot, 'resumeId'>, run: () => Promise<T>): Promise<T> {
  return schedule(input, run, true);
}

async function schedule<T>(input: NativeSlot, run: () => Promise<T>, hub: boolean): Promise<T> {
  input.signal.throwIfAborted();
  const slot = reserve(input, hub);
  reservations.add(slot);
  try {
    return await withWorkerCapacity(
      slot.member,
      slot.signal,
      () => blocked(slot),
      slot.queued,
      async () => {
        assertProject(slot.cwd, slot.checkout);
        slot.running = true;
        try {
          const result = await (hub ? run() : current.run(slot, run));
          slot.signal.throwIfAborted();
          return result;
        } finally {
          slot.running = false;
        }
      },
    );
  } finally {
    reservations.delete(slot);
  }
}
