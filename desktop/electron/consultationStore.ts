import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { atomicJson } from '../../src/core/configFiles.js';
import { agentIdSchema } from '../../src/core/agentSchema.js';
import { workspacePaths } from './workspaces.js';
import type { ConsultationTopic } from '../src/shared/consultations.js';
import { objectId } from '../../src/core/review.js';

const uuid = z.string().uuid();
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const id = uuid;
const projectKey = fingerprint;
const text = z.string().max(16_000);
const title = z.string().trim().min(1).max(80);
const file = z.object({ name: z.string().min(1).max(255), bytes: z.instanceof(Uint8Array) }).strict();

const reviewSource = z.object({
  projectKey, sessionId: id, member: agentIdSchema, fingerprint,
  candidateId: z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/), head: z.string().regex(objectId),
}).strict().optional();

export const consultationCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list') }).strict(),
  z.object({ type: z.literal('create'), projectKey, member: agentIdSchema, fingerprint, reviewSource }).strict(),
  z.object({ type: z.literal('verifyReviewQuote'), projectKey, id, messageId: id,
    text: text.refine(t => !!t.trim() && !t.includes('\0')) }).strict(),
  z.object({ type: z.literal('rename'), projectKey, id, title }).strict(),
  z.object({ type: z.literal('delete'), projectKey, id }).strict(),
  z.object({ type: z.literal('draft'), projectKey, id, text }).strict(),
  z.object({ type: z.literal('stop'), projectKey, id, requestId: uuid }).strict(),
  z
    .object({
      type: z.literal('send'),
      projectKey,
      id,
      fingerprint,
      text: text.refine((v) => !!v.trim()),
      context: z.enum(['native','resume','recent','current']).optional(),
      after: uuid.nullable().optional(),
      files: z.array(file).max(4).optional(),
    })
    .strict(),
]);

const count = z.number().int().nonnegative().safe();
const baseline = z.object({
  version: z.string().max(80), binding: fingerprint,
  total: z.object({
    tokens:count, input:count.optional(), output:count.optional(), cacheRead:count.optional(), reasoning:count.optional(),
  }).optional(),
});
export type NativeBaseline = z.infer<typeof baseline>;
const saved = z.object({
  codex: baseline.optional().catch(undefined),
  projectKey,
  resumeId: z.string().min(1).max(256).optional(),
  topic: z.object({
    id, reviewSource,
    title,
    member: z.object({
      id: agentIdSchema,
      name: z.string(),
      model: z.string().optional(),
      service: z.string().optional(),
      fingerprint,
      engine: z.enum(['native', 'local', 'api']),
      continuation: z.enum(['native', 'transcript']),
      images: z.boolean(),
      blocked: z.string().optional(),
    }),
    messages: z
      .array(
        z.object({
          id,
          role: z.enum(['user', 'assistant']),
          text: z.string().max(100_000),
          at: count,
          tokens: count.optional(),
          usage: z.object({
            input:count.optional(), output:count.optional(), cacheRead:count.optional(), elapsedMs:count,
            context:z.enum(['native','fresh','history']),
          }).optional().catch(undefined),
          files: z.array(z.string().max(255)).max(4).optional(),
        }),
      )
      .max(2000),
    draft: text,
    updated: count,
    phase: z.enum(['idle', 'queued', 'running', 'stopping', 'stopped', 'failed', 'interrupted']),
    requestId: uuid.optional(),
    note: z.string().max(1024).optional(),
    calls: count,
    tokens: count.optional(),
  }),
});
export {saved as storedConsultation};
export type StoredTopic = z.infer<typeof saved>;
const maxFile = 4 * 1024 * 1024;

function read(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFile) throw Error('记录无效。');
  return JSON.parse(readFileSync(path, 'utf8'));
}

// No renderer-supplied folder, job handle or native session ID is ever restored.
export class ConsultationBook {
  readonly entries = new Map<string, StoredTopic>();
  revision = 0;
  warning?: string;
  private readonly folder: string;

  constructor(
    dir: string,
    readonly key: string,
  ) {
    this.folder = workspacePaths(dir).consultations;
    if (!existsSync(this.folder)) return;
    this.checkDirectory();
    for (const name of readdirSync(this.folder)) {
      if (!name.endsWith('.json') || name.startsWith('lead-')) continue;
      try {
        const record = saved.parse(read(join(this.folder, name)));
        const { topic } = record;
        if (record.projectKey !== key || name !== topic.id + '.json') throw Error();
        if (topic.requestId || ['queued', 'running', 'stopping'].includes(topic.phase)) {
          topic.phase = 'interrupted';
          topic.note = '上次咨询已中断，没有自动重发。请核对已发生的用量。';
          topic.requestId = undefined;
          record.resumeId = undefined;
        }
        if (!record.resumeId) record.codex = undefined;
        this.entries.set(topic.id, record);
      } catch {
        this.warning = '部分咨询记录损坏，已跳过并保留原文件。';
      }
    }
  }
  private checkDirectory() {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    if (![dirname(this.folder), this.folder].every((p) => lstatSync(p).isDirectory()))
      throw Error('咨询存储位置异常。');
  }
  private path(topicId: string) {
    return join(this.folder, uuid.parse(topicId) + '.json');
  }
  get(id: string) {
    const record = this.entries.get(id);
    if (!record) throw Error('未找到这个话题，请重新打开。');
    return record;
  }
  save(topic: ConsultationTopic, resumeId?: string, baseline?: NativeBaseline) {
    const prior = this.entries.get(topic.id);
    const codex = resumeId ? baseline ?? (prior?.resumeId === resumeId ? prior.codex : undefined) : undefined;
    const record = { projectKey: this.key, topic, resumeId, codex };
    this.checkDirectory();
    if (Buffer.byteLength(JSON.stringify(record, null, 2)) >= maxFile) throw Error('话题过长，请另开话题。');
    atomicJson(this.path(topic.id), record);
    this.entries.set(topic.id, record);
    this.revision++;
  }
  delete(id: string) {
    this.checkDirectory();
    unlinkSync(this.path(id));
    this.entries.delete(id);
    this.revision++;
  }

  // Lead drafts stay in the project identity directory and are excluded from search.
  leadDraft(conversationId: string, value?: string) {
    const file = join(this.folder, 'lead-' + uuid.parse(conversationId) + '.json');
    if (value === undefined && !existsSync(file)) return '';
    this.checkDirectory();
    if (value !== undefined) {
      if (value) atomicJson(file, { text: value });
      else if (existsSync(file)) unlinkSync(file);
      return value;
    }
    return z.string().max(500_000).parse(read(file).text);
  }
}
