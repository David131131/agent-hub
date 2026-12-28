import { z } from 'zod';
import { referencePin } from './referenceCommands.js';
import { normalizePlan } from '../../src/core/plan.js';
import { memoryFile } from '../../src/core/memoryStore.js';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';
export { pendingProjectData } from './projectMigration.js';
import { canonicalPath } from '../../src/core/windowsPaths.js';
import { deliveryFields } from './deliveryFields.js';
import { deliveryRecord } from '../../src/core/review.js';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve, relative, extname, basename, dirname } from 'node:path';
import { expandHome, hubHome, type Asset } from '../../src/core/index.js';
import type { ConversationArchive } from '../src/shared/conversations.js';
import { isAgentId, type PersistedWorkspace, type WorkspaceState } from '../src/shared/types.js';

function workspacesDir(): string {
  return join(hubHome(), 'workspaces');
}

function fileFor(projectDir: string): string {
  return join(workspacesDir(), projectKey(expandHome(projectDir)) + '.json');
}

function sanitizeWorkspace(ws: PersistedWorkspace): PersistedWorkspace {
  // Keep the searchable transcript. The model context and terminal logs are bounded separately.
  const messages = (ws.messages ?? []).map((m) => ({
    ...m,
    planDecision: m.planDecision === 'running' ? ('executed' as const) : m.planDecision,
    meetingLive: undefined, // Never persist transient "live speaking" state across restarts.
  }));
  const waiting = new Set(ws.requests?.flatMap((card) => card.participants.map((p) => p.taskId)));
  const liveTasks = (ws.liveTasks ?? []).map((t) => ({
    ...t,
    control: undefined,
    output: t.output.length > 25_000 ? t.output.slice(-25_000) : t.output,
    status: waiting.has(t.task.id)
      ? ('queued' as const)
      : t.status === 'running' || t.status === 'queued' || t.status === 'merging'
        ? ('failed' as const)
        : t.status,
    error: waiting.has(t.task.id)
      ? undefined
      : t.status === 'running' || t.status === 'queued' || t.status === 'merging'
        ? '上次运行中断，请查看项目历史并从检查点恢复。'
        : t.error,
  }));
  return {
    ...ws,
    ...(ws.requests?.length
      ? {
          requests: ws.requests.map(({ autoVerify, verified, verification, info, recovery, ...card }) => ({
            ...card,
            phase: 'interrupted' as const,
          })),
        }
      : {}),
    messages,
    liveTasks,
    lead: ws.lead
      ? {
          sessionId: ws.lead.sessionId,
          activeAgent: ws.lead.activeAgent,
          configuredLead: ws.lead.configuredLead,
          lastDelivery: ws.lead.lastDelivery,
          totalCostUsd: ws.lead.totalCostUsd,
          history: (ws.lead.history ?? []).slice(-40),
        }
      : undefined,
  };
}

// A decision can be made from project history while a different conversation is active.
function reconcileReviews(projectDir: string, ws: PersistedWorkspace) {
  const lookup = new Map<string, typeof ws.delivery>();
  function current(id?: string | null, fallback?: typeof ws.delivery) {
    if (
      !id ||
      (!fallback?.comparison && !fallback?.undoKey) ||
      !['pending', 'completed', 'partial', 'failed', 'cancelled'].includes(fallback.outcome)
    )
      return fallback;
    if (!lookup.has(id)) {
      try {
        const { d, cwd } = deliveryRecord(id);
        if (cwd === projectDir && deliveryFields.safeParse(d).success) lookup.set(id, d);
      } catch {
        /* Keep the report visible when the underlying project is offline. */
      }
    }
    const delivery = lookup.get(id) ?? fallback;
    return fallback.localReport && delivery ? { ...delivery, localReport:true } : delivery;
  }
  const latest = current(ws.runId, ws.delivery);
  if (ws.lead && latest && ws.delivery?.outcome !== latest.outcome)
    ws.lead.lastDelivery = '上次执行 ' + ws.runId + ' · ' + latest.outcome;
  ws.delivery = latest;
  for (const m of ws.messages ?? []) if (m.delivery) m.delivery = current(m.runId, m.delivery);
  return ws;
}

export class CorruptWorkspaceError extends Error {
  constructor(
    readonly path: string,
    readonly canRestore: boolean,
    readonly recover: (choice: 'restore' | 'new') => void,
  ) {
    super('当前对话记录损坏，原文件已保留。' + path);
    this.name = 'CorruptWorkspaceError';
  }
}

function readBytes(path: string) {
  try {
    if (!lstatSync(path).isFile()) throw Error();
    return readFileSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    if (code === 'EACCES' || code === 'EPERM') throw new Error('没有读取对话记录的权限，原文件已保留。' + path);
    throw new Error('无法读取对话记录，原文件已保留。' + path);
  }
}

function replaceBytes(path: string, content: Buffer) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, content, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const previousPath = (path: string) => join(hubHome(), 'backups', 'previous-' + basename(path));
function parseCurrent(bytes: Buffer) {
  return parseConversation(new TextDecoder('utf-8', { fatal: true }).decode(bytes), undefined, true);
}

// Only a missing file allows implicit creation. A recovery choice applies to
// exactly the damaged bytes shown to the user and the same project folder.
function currentRecord(projectDir: string, path: string) {
  const bytes = readBytes(path);
  if (!bytes) return;
  try {
    return { bytes, data: parseCurrent(bytes) };
  } catch {
    let previous: Buffer | undefined;
    try {
      const candidate = readBytes(previousPath(path));
      if (candidate) {
        parseCurrent(candidate);
        previous = candidate;
      }
    } catch {
      // A broken previous version still permits opening a separate conversation.
    }
    throw new CorruptWorkspaceError(path, !!previous, (choice) => {
      if (path !== fileFor(projectDir) || !readBytes(path)?.equals(bytes))
        throw new Error('对话记录或项目已变化，请重新打开项目。');
      if (choice === 'restore' && !previous) throw new Error('没有可恢复的版本。');
      const dir = join(hubHome(), 'backups');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, 'damaged-' + randomUUID() + '-' + basename(path)), bytes, {
        mode: 0o600, flag: 'wx', flush: true,
      });
      if (choice === 'restore' && previous) replaceBytes(path, previous);
      else writeSnapshot(path, {
        conversationId: randomUUID(), messages: [], liveTasks: [], runWarnings: [],
        runId: null, runMode: null, meetingEnabled: false,
      });
    });
  }
}

// Only skip re-parsing an idle, already-open workspace when a previous full
// validation saw the exact same regular file. New sessions, saves and restores
// always go through currentRecord, including the damaged-file recovery flow.
export type WorkspaceCheck = { stamp?: string };
function workspaceStamp(path:string) {
  try {
    const s=lstatSync(path,{bigint:true});
    if (s.isFile() && s.nlink===1n) return [path,s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':');
  } catch { /* Read normally to distinguish missing data from denied access. */ }
}

export function loadWorkspace(projectDir: string, check?:WorkspaceCheck, validateOnly=false): PersistedWorkspace | null {
  const path=fileFor(projectDir);
  const stamp=check && workspaceStamp(path);
  if (validateOnly && stamp && check?.stamp===stamp) return null;
  if(check)check.stamp=undefined;
  const record = currentRecord(projectDir, path);
  if(!record) return null;
  const current=reconcileReviews(projectDir,record.data);
  if(check && stamp && workspaceStamp(path)===stamp) check.stamp=stamp;
  return current;
}

function writeSnapshot(path: string, data: PersistedWorkspace) {
  const clean = sanitizeWorkspace(data);
  replaceBytes(path, Buffer.from(JSON.stringify(clean) + '\n'));
}

export function saveWorkspace(projectDir: string, data: PersistedWorkspace): void {
  const path = fileFor(projectDir);
  const previous = currentRecord(projectDir, path);
  if (previous) replaceBytes(previousPath(path), previous.bytes);
  writeSnapshot(path, data);
}

const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function archiveDir(projectDir: string) {
  return fileFor(projectDir).replace(/\.json$/, '.chats');
}

// These optional receipts are persisted alongside old conversations. Check
// the shape before the renderer indexes a local task or iterates usage rows.
const count=z.number().finite().nonnegative();
const leadRoute=z.object({
  level:z.enum(['local','light','deep']),
  reason:z.enum(['specified','document','edit','uncertain','complex','manual']),
  member:z.custom(isAgentId).optional(),
});
const creativeReceipt = z.object({ agent: z.custom(isAgentId), status: z.enum(['generated','declined','failed']),
  reason: z.string().max(512).optional(),
  flow:z.object({
    state:z.enum(['waiting','ready','recovered']), recipients:z.array(z.custom(isAgentId)).max(8),
    tasks:count.int().min(1).max(8), finish:z.enum(['completed','early','late-failure','timeout']).optional(),
    evidence:z.enum(['workspace','tool']).optional(), verifiedAt:count.optional(),authorizedAt:count.optional(),
  }).strict().optional() });
const pendingImage = z.object({
  projectKey:z.string().regex(/^[a-f0-9]{64}$/), conversationId:z.string().uuid(), userId:z.string().uuid(),
  binding:z.string().regex(/^[a-f0-9]{64}$/), references:z.array(referencePin).max(5),
  plan:z.custom(v=>!!normalizePlan(v).plan),
}).strict();
const references = z.array(referencePin).min(1).max(5);
const planningUsage=z.object({
  localPlan:z.boolean().optional(),elapsedMs:count.optional(),overheadMs:count.optional(),
  uncachedInput:count.optional(),reasoning:count.optional(),localChecks:count.optional(),handoffMs:count.optional(),
  calls:count, reported:count, tokens:count, input:count.optional(), output:count.optional(), cacheRead:count.optional(),
  durationMs:count, planningTokens:count, planningCalls:count, failedCalls:count, incomplete:z.boolean(),
  rows:z.array(z.object({agent:z.custom(isAgentId),kind:z.string(),status:z.string(),tokens:count.optional(),
    phase:z.enum(['development','repair','verification']).optional(),inFlight:z.literal(true).optional(),
    uncachedInput:count.optional(),reasoning:count.optional(),
    durationMs:count.optional(),cacheRead:count.optional(),stage:z.enum(['planning','media','execution']).optional(),
    input:count.optional(),output:count.optional(),cacheInInput:z.boolean().optional(),promptChars:count.optional()})),
});
export function parseConversation(raw: string, id?: string, allowLegacy = false): PersistedWorkspace {
  const chat: PersistedWorkspace = JSON.parse(raw);
  if (
    !chat ||
    (!(allowLegacy && chat.conversationId === undefined) && (typeof chat.conversationId !== 'string' || !validId.test(chat.conversationId))) ||
    (id !== undefined && chat.conversationId !== id) ||
    (chat.delivery !== undefined && !deliveryFields.safeParse(chat.delivery).success) ||
    !Array.isArray(chat.messages) ||
    !Array.isArray(chat.liveTasks) ||
    !Array.isArray(chat.runWarnings) ||
    chat.liveTasks.some((t) => typeof t?.task?.id !== 'string' || typeof t.output !== 'string') ||
    (chat.requests !== undefined && (!Array.isArray(chat.requests) || chat.requests.some((card) =>
      !card?.query || !Array.isArray(card.participants) || card.participants.some((p) => !isAgentId(p?.agent))
    ))) ||
    (chat.conversationTitle !== undefined && typeof chat.conversationTitle !== 'string') ||
    chat.messages.some(
      (m) =>
        typeof m?.content !== 'string' ||
        typeof m.id !== 'string' ||
        typeof m.timestamp !== 'string' ||
        (m.imageJob !== undefined && !creativeReceipt.safeParse(m.imageJob).success) ||
        (m.pendingImage !== undefined && (!pendingImage.safeParse(m.pendingImage).success ||
           m.imageJob?.flow?.state !== 'waiting' || m.imageJob.status !== 'failed' || m.role !== 'lead' ||
           m.pendingImage.conversationId !== chat.conversationId || !!m.plan || !!m.coordinationId)) ||
        (m.references !== undefined && !references.safeParse(m.references).success) ||
        (m.planningUsage !== undefined && !planningUsage.safeParse(m.planningUsage).success) ||
        (m.executionRunId !== undefined && (m.role!=='lead' || !m.plan || typeof m.executionRunId!=='string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(m.executionRunId))) ||
        (m.leadRoute !== undefined && (!leadRoute.safeParse(m.leadRoute).success ||
          (m.leadRoute.level==='local' && (!m.leadRoute.member || m.plan?.tasks?.length!==1 ||
            typeof m.plan.tasks[0]?.instructions!=='string')))) ||
        (m.delivery !== undefined && !deliveryFields.safeParse(m.delivery).success) ||
        (m.plan && (!Array.isArray(m.plan.tasks) || m.plan.tasks.some((t) => !t || typeof t.id !== 'string'))) ||
        (m.meeting && (!Array.isArray(m.meeting.entries) || m.meeting.entries.some((e) => !e))),
    ) ||
    (chat.lead?.activeAgent && !isAgentId(chat.lead.activeAgent)) ||
    (chat.lead?.history && !Array.isArray(chat.lead.history))
  ) {
    throw new Error('对话记录损坏，无法打开。');
  }
  return chat;
}

export function conversationArchive(projectDir: string): ConversationArchive {
  const identity = projectKey(expandHome(projectDir));
  const dir = archiveDir(projectDir);
  function pathFor(id: string) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('对话编号无效。');
    return join(dir, id + '.json');
  }
  return {
    write(data) {
      assertProject(expandHome(projectDir), identity);
      const path = pathFor(data.conversationId ?? '');
      mkdirSync(dir, { recursive: true });
      writeSnapshot(path, data);
    },
    read(id) {
      assertProject(expandHome(projectDir), identity);
      const path = pathFor(id);
      try {
        return reconcileReviews(projectDir, parseConversation(readFileSync(path, 'utf8'), id));
      } catch {
        throw new Error('无法读取该项目的对话，当前对话已保留。');
      }
    },
    async *entries(excludeId) {
      if (!existsSync(dir)) return;
      for (const file of await readdir(dir, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue;
        const id = file.name.slice(0, -5);
        if (!validId.test(id) || id === excludeId) continue;
        try {
          yield parseConversation(await readFile(pathFor(id), 'utf8'), id);
        } catch {
          // One unreadable file must not hide other conversations or overwrite it.
        }
      }
    },
  };
}

// Bind auxiliary data to the original directory before moving the project.
// Removing a shortcut or recent-list entry always keeps this data.
export function prepareArtifactTrash(dir: string) {
  const root = resolve(expandHome(dir));
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return;
  const home = canonicalPath(hubHome());
  const path = join(home, 'artifacts', projectKey(root));
  if (!existsSync(path)) return;
  const original = lstatSync(path, { bigint: true });
  const verify = () => {
    const current = lstatSync(path, { bigint: true });
    if (!current.isDirectory() || current.ino !== original.ino || current.dev !== original.dev ||
        current.ctimeNs !== original.ctimeNs || canonicalPath(path) !== path)
      throw new Error('交付快照目录已变化，已保留。');
  };
  verify();
  return async (trash: (target: string) => Promise<void>) => {
    verify();
    await trash(path);
  };
}

export function prepareMemoryTrash(dir: string) {
  const root = resolve(expandHome(dir));
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return;
  const path = memoryFile(root);
  if (!existsSync(path)) return;
  const original = lstatSync(path, { bigint: true });
  return async (trash: (file: string) => Promise<void>) => {
    const current = lstatSync(path, { bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.ino !== original.ino ||
        current.dev !== original.dev || current.ctimeNs !== original.ctimeNs ||
        canonicalPath(path) !== join(canonicalPath(hubHome()), 'memory', basename(path)))
      throw new Error('项目记忆文件已变化，已保留。');
    await trash(path);
  };
}

/** Keep both the active conversation and the archive recoverable alongside a trashed project. */
export async function trashWorkspace(projectDir: string, trash: (path: string) => Promise<void>): Promise<void> {
  await prepareWorkspaceTrash(projectDir)?.(trash);
}

export function prepareWorkspaceTrash(projectDir: string) {
  const root = resolve(expandHome(projectDir));
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return;
  const paths = Object.values(workspacePaths(root));
  return async (trash: (path: string) => Promise<void>) => {
    for (const path of paths) if (existsSync(path)) await trash(path);
  };
}

export function workspacePaths(dir: string) {
  const current = fileFor(dir);
  return { current, archive: current.replace(/\.json$/, '.chats'), media: current.replace(/\.json$/, '.media'),
    workSessions: current.replace(/\.json$/, '.work-sessions'),
    consultations: current.replace(/\.json$/, '.consultations') };
}

function mediaDir(dir: string) {
  return fileFor(dir).replace(/\.json$/, '.media');
}
function folderFor(state: WorkspaceState) {
  if (!validId.test(state.conversationId)) throw new Error('对话编号无效。');
  return join(mediaDir(state.path), state.conversationId);
}

export function storeAsset(
  state: WorkspaceState,
  bytes: Uint8Array,
  name: string,
  kind: Asset['kind'],
  source?: string,
): Asset {
  const folder = folderFor(state);
  const ext = extname(name).slice(1).toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new Error('文件扩展名无效。');
  const id = randomUUID() + '.' + ext;
  // Reject redirected media or conversation directories before writing any
  // uploaded bytes, even when the sender never opens the library.
  const home = resolve(hubHome());
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const base = canonicalPath(home);
  for (const dir of [workspacesDir(), mediaDir(state.path), folder]) {
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory() || canonicalPath(dir) !== join(base, relative(home, dir)))
      throw Error('素材目录已变化，未保存文件。');
  }
  writeFileSync(join(folder, id), bytes, { flag: 'wx', mode: 0o600 });
  return { name, id, kind, source, size: bytes.length };
}

export function findAsset(state: WorkspaceState, id: string) {
  const asset = state.messages.flatMap((m) => [...(m.files ?? []), m.artifact]).find((a) => a?.id === id);
  if (!asset || !validId.test(id.split('.')[0]) || !/^[a-f0-9-]+\.[a-z0-9]{1,8}$/.test(id))
    throw new Error('当前对话中没有此文件。');
  return { asset, path: join(folderFor(state), id) };
}
