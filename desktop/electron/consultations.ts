import { bindConsultation, clientVersion, matchesThread, selectContext, type Selection } from './consultationContext.js';
import type { CodexMeter } from '../../src/core/workSessions/native/codexUsage.js';
import { sessionTitle } from '../src/shared/sessionTitle.js';
import { createHash, randomUUID } from 'node:crypto';
import { loadConfig, type HubConfig } from '../../src/core/config.js';
import { agentMeta, isApiProvider, isLocalAgent, providerId, type AgentId } from '../../src/core/registry.js';
import { apiCredentials } from '../../src/core/connections.js';
import { leadRecipient } from '../../src/core/leadRecipient.js';
import { checkBudget, meterTurn, usageSettings } from '../../src/core/usageStore.js';
import { createAdapters, requireAdapter, type AdapterMap } from '../../src/core/adapters/index.js';
import type { AgentRunResult, AgentStatus } from '../../src/core/types.js';
import { withConsultationSlot } from '../../src/core/consultationSlots.js';
import { runConsultation } from '../../src/core/consultations/index.js';
import { diagnoseTaskFailure } from '../../src/core/retry.js';
import { withReferences } from '../../src/core/references/index.js';
import { acceptsReference } from '../../src/core/references/capabilities.js';
import { checkFiles } from '../../src/core/attachments.js';
import type { Upload } from '../../src/core/mediaTypes.js';
import type {
  ConsultationCommand,
  ConsultationMember,
  ConsultationState,
  ConsultationTopic,
} from '../src/shared/consultations.js';
import type { ReviewSource } from '../src/shared/consultations.js';
import type { ReviewAppend } from '../src/shared/reviewTransfer.js';
import { ConsultationBook, consultationCommand } from './consultationStore.js';

interface OpenProject {
  key: string;
  statuses: AgentStatus[];
}
interface Pending extends Selection {
  dir: string;
  topicId: string;
  key: string;
  controller: AbortController;
}
const changed = '项目、成员或连接已改变，请核对接收方并新建话题。';
// Never store the CLI's raw output, command, or partial answer in a failure notice.
function consultationFailure(agent: AgentId, response: AgentRunResult, dispatched: boolean) {
  const issue = diagnoseTaskFailure(response);
  if (issue?.kind === 'quota') return '该成员额度不足或达到速率限制，请稍后再试。';
  if (issue?.kind === 'login') return '请在「模型与连接」完成登录，再手动发送。';
  if (response.error?.includes('原生会话')) return '原生会话未能核对，请新建话题。';
  if (issue?.kind === 'permission' || response.errorKind === 'denied')
    return '只读咨询无法批准所需操作。可把相关代码或差异作为文本附上，再手动发送。';
  if (issue?.kind === 'offline' || issue?.kind === 'network') return issue.title + '。请检查连接后再手动发送。';
  if (!dispatched) return '请求未发出，请核对成员和权限。';
  const usage = response.tokens != null ? '本次已报告 ' + response.tokens.toLocaleString() + ' Token。' : '';
  const hint = providerId(agent) === 'gemini'
    ? '只读咨询无法处理工具确认。可附上代码或差异，让成员直接分析文本。'
    : '请核对成员连接和所需材料。';
  return '未收到有效答复。' + usage + hint + '没有自动重试。';
}
function memberFor(config: HubConfig, id: AgentId, project: OpenProject, localOnly: boolean): ConsultationMember {
  const meta = agentMeta(id);
  const provider = providerId(id);
  const member: ConsultationMember = {
    id,
    name: meta.name,
    images: meta.supportsImages,
    continuation: meta.session,
    engine: meta.connection ?? 'native',
    fingerprint: '',
  };
  if (localOnly && !isLocalAgent(id)) return { ...member, blocked: '仅本地模式已停用此成员' };
  try {
    const { recipient, service } = leadRecipient(config, id);
    member.model = recipient.model;
    member.service = service;
    // The account chosen in a vendor CLI is managed by that CLI. Only bind
    // values we actually know. Never copy an API credential into a topic.
    const api = isApiProvider(provider) ? apiCredentials(provider) : undefined;
    member.fingerprint = createHash('sha256')
      .update(JSON.stringify([project.key, recipient.fingerprint, api?.key]))
      .digest('hex');
    const status = project.statuses.find((s) => s.id === id) ?? project.statuses.find((s) => s.id === provider);
    if (clientVersion(project.statuses,id)) member.canStartNative = true;
    if (isApiProvider(provider) && !api) member.blocked = '请先配置模型接口';
    else if (!status?.installed || status.auth === 'missing') member.blocked = '请先检查账号连接并刷新团队状态';
  } catch {
    member.blocked = '连接信息不可用，请检查账号配置';
  }
  return member;
}

function selectedReply(topic: ConsultationTopic, messageId: string, text: string) {
  const message = topic.messages.find(m => m.id === messageId);
  if (message?.role !== 'assistant' || !message.text.replace(/\r\n?/g, '\n').includes(text))
    throw Error('未找到原回复中的选段，请重新选取。');
}

export class ConsultationCenter {
  checkReviewSource?: (dir: string, source: ReviewSource) => void;

  // Check the author without reusing a read-only thread or a review candidate.
  checkSuggestion(dir:string, key:string, member:AgentId, quote:{ topicId:string; messageId:string; text:string }) {
    if (this.opened(dir).key !== key) throw Error(changed);
    const { topic } = this.book(dir,key).get(quote.topicId);
    if (topic.reviewSource || topic.member.id !== member) throw Error(changed);
    this.recipient(this.recipients(dir,key).members, member, topic.member.fingerprint);
    selectedReply(topic, quote.messageId, quote.text);
  }

  // A return can only quote an assistant reply in this exact local discussion.
  reviewSelection(dir: string, action: ReviewAppend) {
    const { key } = this.opened(dir);
    if (key !== action.projectKey) throw Error(changed);
    const { topic } = this.book(dir, key).get(action.topicId);
    const source = topic.reviewSource;
    if (!source || source.projectKey !== key || source.sessionId !== action.id ||
        source.candidateId !== action.candidateId || source.head !== action.head ||
        source.fingerprint !== action.fingerprint || source.member === topic.member.id) throw Error(changed);
    this.recipient(this.recipients(dir, key).members, topic.member.id, topic.member.fingerprint);
    selectedReply(topic, action.messageId, action.text);
    return source;
  }

  private readonly books = new Map<string, ConsultationBook>();
  private readonly jobs = new Map<string, Pending>();
  onChange?: (dir: string, completed?: ConsultationTopic) => void;

  constructor(
    private readonly opened: (dir: string) => OpenProject,
    private readonly adapters: (config: HubConfig) => AdapterMap = createAdapters,
    private readonly configFor: (dir: string) => HubConfig = loadConfig,
  ) {}

  notify(dir: string, topic?: ConsultationTopic) {
    // Closing a window must never change the outcome of a model call.
    try {
      this.onChange?.(dir, topic);
    } catch {
      /* next refresh reads the saved state */
    }
  }
  get busy() {
    return this.jobs.size > 0;
  }
  hasRequest(requestId: string) {
    return this.jobs.has(requestId);
  }
  has(key: string) {
    return [...this.jobs.values()].some((job) => job.key === key);
  }
  forget(key: string) {
    this.books.delete(key);
  }
  stopAll() {
    for (const job of this.jobs.values()) job.controller.abort();
  }
  private book(dir: string, key: string) {
    let book = this.books.get(key);
    if (!book) {
      book = new ConsultationBook(dir, key);
      this.books.set(key, book);
    }
    return book;
  }
  leadDraft(dir: string, cid: string, value?: string) {
    return this.book(dir, this.opened(dir).key).leadDraft(cid, value);
  }
  private recipients(dir: string, key: string) {
    const project = this.opened(dir);
    if (project.key !== key) throw Error(changed);
    const config = this.configFor(dir);
    const localOnly = usageSettings(dir).mode === 'local-only';
    return { config, members: config.enabledAgents.map((id) => memberFor(config, id, project, localOnly)) };
  }
  private recipient(members: ConsultationMember[], id: AgentId, fingerprint: string) {
    const member = members.find((m) => m.id === id);
    if (!member || !member.fingerprint || member.fingerprint !== fingerprint) throw Error(changed);
    if (member.blocked) throw Error(member.blocked);
    return member;
  }
  private state(book: ConsultationBook, members: ConsultationMember[], statuses: AgentStatus[]): ConsultationState {
    return {
      projectKey: book.key,
      members,
      revision: book.revision,
      warning: book.warning,
      topics: Array.from(book.entries.values(), (entry) => {
        // A malformed or legacy binding can leave an ID without verifiable counters.
        // Show the reset notice instead of offering to start on top of that ID.
        if (!entry.resumeId || providerId(entry.topic.member.id) !== 'codex') return entry.topic;
        const member = members.find(m=>m.id===entry.topic.member.id && m.fingerprint===entry.topic.member.fingerprint);
        const ready=member?.canStartNative && matchesThread(entry, clientVersion(statuses,member.id));
        return {...entry.topic, nativeReady:!!ready};
      }).sort((a, b) => b.updated - a.updated),
    };
  }
  command(dir: string, input: ConsultationCommand): ConsultationState {
    const action = consultationCommand.parse(input);
    if (action.type === 'stop') {
      // Even a removed directory must not prevent cancellation. Only the exact
      // old job can be stopped. The branch below still guards reading its data.
      const job = this.jobs.get(action.requestId);
      if (job?.dir === dir && job.topicId === action.id && job.key === action.projectKey) job.controller.abort();
    }
    const { key } = this.opened(dir);
    if (action.type !== 'list' && key !== action.projectKey) throw Error(changed);
    const book = this.book(dir, key);
    let members: ConsultationMember[] = [];
    let warning: string | undefined;
    try {
      members = this.recipients(dir, key).members;
    } catch (error) {
      if (action.type === 'create' || action.type === 'send') throw error;
      warning = '暂时无法读取配置或预算，仍可查看历史和保存草稿。请检查设置。';
    }
    const snapshot = () => {
      const current = this.state(book, members, this.opened(dir).statuses);
      if (warning) current.warning = [current.warning, warning].filter(Boolean).join(' ');
      return current;
    };
    if (action.type === 'list') return snapshot();
    if (action.type === 'create') {
      const member = this.recipient(members, action.member, action.fingerprint);
      const { reviewSource } = action;
      if (reviewSource) {
        if (!this.checkReviewSource || reviewSource.projectKey !== key || reviewSource.member === member.id)
          throw Error(changed);
        this.checkReviewSource(dir, reviewSource);
      }
      const now = Date.now();
      const topic: ConsultationTopic = {
        ...(reviewSource ? { reviewSource } : {}),
        id: randomUUID(),
        title: member.name + ' · 新话题',
        member,
        updated: now,
        phase: 'idle',
        calls: 0,
        draft: '',
        messages: [],
      };
      book.save(topic);
      const state = snapshot();
      state.topics = [topic, ...state.topics.filter((t) => t.id !== topic.id)];
      return state;
    }

    const { topic, resumeId } = book.get(action.id);
    switch (action.type) {
      case 'verifyReviewQuote':
        // A version mismatch prevents returning to the worker. A deliberate
        // quote to the current lead still requires the original project and author.
        if (topic.reviewSource?.projectKey !== key) throw Error(changed);
        this.recipient(members, topic.member.id, topic.member.fingerprint);
        selectedReply(topic, action.messageId, action.text);
        break;
      case 'stop':
        if (topic.requestId === action.requestId && this.jobs.has(action.requestId))
          book.save({ ...topic, phase: 'stopping', note: '正在停止本次咨询' }, resumeId);
        break;
      case 'delete':
        if (topic.requestId) throw Error('请先停止这条咨询。');
        book.delete(topic.id);
        break;
      case 'rename':
        book.save({ ...topic, title: action.title, updated: Date.now() }, resumeId);
        break;
      case 'draft':
        if (topic.draft !== action.text) book.save({ ...topic, draft: action.text }, resumeId);
        break;
      case 'send': {
        if (topic.requestId) throw Error('本话题已有问题正在处理。');
        if (topic.member.fingerprint !== action.fingerprint) throw Error(changed);
        const member = this.recipient(members, topic.member.id, action.fingerprint);
        if (action.after!==undefined && action.after!==(topic.messages.at(-1)?.id ?? null))
          throw Error('话题状态已变化，请核对后再发送。');
        const version = clientVersion(this.opened(dir).statuses,member.id);
        selectContext(book.get(action.id), version, action.context);
        const files = action.files ?? [];
        for (const file of files) {
          if (!acceptsReference(member.id, file.name))
            throw Error('当前成员不支持此类原件，不会转交其他成员解析。');
        }
        checkFiles(files, 'chat');
        checkBudget(dir);
        const requestId = randomUUID();
        const now = Date.now();
        const message = {
          id: requestId,
          role: 'user' as const,
          text: action.text.trim(),
          at: now,
          files: files.length ? files.map((f) => f.name) : undefined,
        };
        const next: ConsultationTopic = {
          ...topic,
          phase: 'queued',
          requestId,
          note: '等待派发',
          draft: '',
          title:
            topic.messages.length === 0 && topic.title === topic.member.name + ' · 新话题'
              ? sessionTitle(message.text, 48)
              : topic.title,
          updated: now,
          messages: [...topic.messages, message],
        };
        if (next.messages.length > 1999 || Buffer.byteLength(JSON.stringify(next, null, 2)) > 3 * 1024 * 1024)
          throw Error('话题过长，请另开话题。');
        book.save(next, resumeId);
        const job = { dir, key, topicId: topic.id, version, context:action.context, controller: new AbortController() };
        this.jobs.set(requestId, job);
        void this.run(book, job, requestId, files);
        break;
      }
    }
    return snapshot();
  }

  private async run(book: ConsultationBook, job: Pending, requestId: string, files: Upload[]) {
    const { dir, key, topicId, controller } = job;
    const signal = controller.signal;
    const entry = book.get(topicId);
    const { topic: initial, resumeId } = entry;
    let meter:CodexMeter|undefined;
    let detail:NonNullable<ConsultationTopic['messages'][number]['usage']>|undefined;
    const { id: agent, fingerprint } = initial.member;
    const history = job.context==='current' ? [] : initial.messages
      .slice(0, -1)
      .filter((message, i, all) => message.role === 'assistant' || all[i + 1]?.role === 'assistant');
    let dispatched = false;
    let tokens: number | undefined;
    let result: AgentRunResult | undefined;
    let note: string | undefined;
    const update = (phase: 'running' | 'queued', detail: string) => {
      const { topic } = book.get(topicId);
      if (signal.aborted || topic.requestId !== requestId) throw Error(changed);
      if (topic.note === detail && topic.phase === phase) return;
      book.save({ ...topic, phase, note: detail }, resumeId);
      this.notify(dir);
    };
    try {
      await withConsultationSlot(
        key,
        agent,
        signal,
        (why) => update('queued', why),
        async () => {
          await withReferences(
            agent,
            files,
            signal,
            async (context, images, referenceFiles) => {
              signal.throwIfAborted();
              const { config, members } = this.recipients(dir, key);
              this.recipient(members, agent, fingerprint);
              const version = clientVersion(this.opened(dir).statuses,agent);
              if ((job.context==='resume' || job.context==='native') && job.version!==version) throw Error(changed);
              const selected = selectContext(book.get(topicId),version,job.context);
              meter = selected.meter;
              const base = requireAdapter(this.adapters(config), agent);
              checkBudget(dir);
              update('running', selected.resumeId ? '正在续接本话题的原生会话' : '正在独立咨询');
              result = await runConsultation({
                agent,
                cwd: dir,
                topicId,
                history,
                resumeId: selected.resumeId,
                codexMeter: meter,
                signal,
                images,
                referenceFiles,
                text: initial.messages.at(-1)!.text + context,
                timeoutMs: Math.min(2_147_483_647, Math.ceil(config.taskTimeoutMinutes * 60_000)),
                adapter: {
                  id: base.id,
                  name: base.name,
                  strengths: base.strengths,
                  installCommand: base.installCommand,
                  loginCommand: () => base.loginCommand(),
                  detect: (opts) => base.detect(opts),
                  run: (prompt, opts) =>
                    meterTurn(dir, agent, {
                      kind: 'consultation', taskId: topicId,
                      continuation:opts.usageTag?.continuation,
                      contextChars: { ...opts.usageTag?.contextChars, prompt:prompt.length,
                        system:opts.systemPrompt?.length, attachments:context.length },
                    }, signal, async () => {
                      dispatched = true;
                      const raw = await base.run(prompt, opts);
                      dispatched = raw.dispatched !== false;
                      const stats = raw.tokenUsage?.scope==='unknown' ? undefined : raw.tokenUsage;
                      const valid = (n?:number) => typeof n==='number' && Number.isSafeInteger(n) && n>=0 ? n : undefined;
                      detail = {
                        elapsedMs:valid(Math.round(raw.durationMs)) ?? 0, input:valid(stats?.input),
                        output:valid(stats?.output), cacheRead:valid(stats?.cacheRead),
                        context:selected.resumeId?'native':history.length?'history':'fresh',
                      };
                      if (dispatched && raw.tokens !== undefined && Number.isSafeInteger(raw.tokens) && raw.tokens >= 0)
                        tokens = raw.tokens;
                      return raw;
                    }),
                },
              });
              if (!result.ok) note = consultationFailure(agent, result, dispatched);
            },
          );
        },
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      note =
        /预算|仅本地|连接已改变|账号连接|话题过长|附件解析结果过长/.test(reason) && !dispatched
          ? reason.slice(0, 256)
          : '未能完成咨询，请检查接收方和连接。没有自动重试。';
    } finally {
      this.jobs.delete(requestId);
      const { topic } = book.get(topicId);
      if (topic.requestId !== requestId) return;
      const response = result as AgentRunResult | undefined;
      const success = !signal.aborted && response?.ok && !note;
      const next: ConsultationTopic = {
        ...topic,
        requestId: undefined,
        updated: Date.now(),
        phase: signal.aborted ? 'stopped' : success ? 'idle' : 'failed',
        note: signal.aborted ? (dispatched ? '已停止，发出的调用仍计入用量' : '已取消，没有派发') : note,
        calls: topic.calls + Number(dispatched),
        tokens: tokens === undefined ? topic.tokens : (topic.tokens ?? 0) + tokens,
      };
      if (success && response) {
        const answer =
          response.text.length > 100_000 ? response.text.slice(0, 99_980) + '…（答复过长，已截断）' : response.text;
        next.messages = [
          ...topic.messages,
          { id: randomUUID(), role: 'assistant', text: answer, at: next.updated, tokens, usage:detail },
        ];
        if ((meter || next.member.continuation === 'native') && !response.sessionId)
          next.note = '本次没有可续接的原生标识，后续将使用本话题近期文字。';
      }
      // Never resume a session after an ambiguous cancellation or partial failure.
      const session = success ? response?.sessionId : dispatched ? undefined : resumeId;
      const codex = success && session && meter?.version && meter.thread===session
        ? bindConsultation(key,topic,meter.version,session,meter.total)
        : (!dispatched ? entry.codex : undefined);
      try {
        book.save(next, session, codex);
      } catch {
        book.entries.set(topicId, { projectKey: key, topic: next, resumeId: session, codex });
        book.revision++;
        book.warning = '本次结果只保留在内存中，请检查本地存储。';
      }
      this.notify(dir, next);
    }
  }
}
