import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { dialog, type BrowserWindow } from 'electron';
import { inspectRepairSource, makeRepairCandidate, type RepairSource } from '../../../src/core/desktopRepair.js';
import { newRunId } from '../../../src/core/executor.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { deliveryRecord } from '../../../src/core/review.js';
import { usageTotals } from '../../../src/core/usage.js';
import { usageReport } from '../../../src/core/usageStore.js';
import type { PreviewSource } from '../../src/shared/previews.js';
import type {
  RepairOffer,
  RepairRecord,
  RepairRequest,
  RepairScope,
  RepairSelection,
} from '../../src/shared/repairs.js';
import type { DesktopCheckCenter } from './center.js';
import type { ProjectSessions } from '../sessions.js';
import type { TrialSessions } from '../trialSessions.js';
import { redact } from '../runtime/process.js';
import { replaySteps, startReplay, waitReplayClosed } from './replay.js';
import { checkedRecipient, dispatchRepair, recipients, repairGoal, type Recipient } from './repairWorker.js';
import { inFlight, RepairStore, summary, type StoredRepair } from './repairStore.js';

type Binding = Required<RepairScope> & { key: string };
type Offer = {
  binding: Binding;
  source: RepairSource;
  agents: Recipient[];
  selection: RepairSelection;
  expires: number;
};
type Active = { controller: AbortController; item: StoredRepair; checkId?: string; done?: Promise<void> };
const stale = () => Error('项目、对话或验收版本已变化，请重新打开对应版本并检查。');
function same(a: RepairSource, b: RepairSource) {
  return (
    a.key === b.key &&
    a.base === b.base &&
    a.head === b.head &&
    a.ref === b.ref &&
    a.runId === b.runId &&
    a.candidateKey === b.candidateKey
  );
}
function stamp(source: RepairSource, conversation: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        conversation,
        source.key,
        source.base,
        source.head,
        source.ref,
        source.runId,
        source.candidateKey,
      ]),
    )
    .digest('hex');
}
function problem(e: unknown) {
  const message = e instanceof Error ? redact(e.message) : '';
  return message && !/^[a-z]+:|^Command failed/i.test(message) ? message : '未完成本次操作，请检查项目和运行环境。';
}

export class RepairCenter {
  private readonly store = new RepairStore();
  private readonly offers = new Map<string, Offer>();
  private readonly running = new Map<string, Active>();
  constructor(
    private sessions: ProjectSessions,
    private trials: TrialSessions,
    private checks: DesktopCheckCenter,
    private host: () => BrowserWindow | null,
  ) {}
  private scope({ dir, conversationId }: RepairScope): Binding {
    const current = this.sessions.states.find((row) => row.path === dir)?.conversationId;
    if (!current || (conversationId && conversationId !== current)) throw stale();
    return { dir, conversationId: current, key: projectKey(this.sessions.previewRoot(dir)) };
  }
  private visible() {
    const w = this.host();
    if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) throw Error('请打开主窗口后重新确认。');
    return w;
  }
  async origin(version: PreviewSource) {
    try {
      const b = this.scope(version);
      const source = await inspectRepairSource(version.dir, version.runId);
      if (source.key === b.key && this.scope(b).key === b.key) return stamp(source, b.conversationId);
    } catch {
      /* Checking an uncommitted or non-Git app is still allowed. */
    }
  }
  private async validate(b: Binding, source: RepairSource, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!same(source, await inspectRepairSource(b.dir, source.runId)) || this.scope(b).key !== source.key)
      throw stale();
    signal?.throwIfAborted();
  }
  async prepare(request: RepairSelection): Promise<RepairOffer> {
    const b = this.scope(request);
    const { report, origin } = this.checks.repairInput(request.checkId);
    if (report.dir !== b.dir || !request.selected.length) throw stale();
    replaySteps(report.steps, request.selected);
    if (
      report.steps.some((s) =>
        [s.target, s.expected].some(
          (t) => t && (redact(t) !== t || /密码|验证码|访问令牌|私钥|密钥|password|authorization/i.test(t)),
        ),
      )
    )
      throw Error('步骤中可能包含敏感信息，请去除后再验收，或使用手动草稿。');
    const [source, usage] = await Promise.all([inspectRepairSource(b.dir, report.runId), usageReport(b.dir)]);
    if (source.key !== b.key || origin !== stamp(source, b.conversationId) || this.scope(b).key !== b.key)
      throw stale();
    const agents = recipients(this.sessions, b.dir, b.conversationId);
    const remaining = usage.settings.dailyLimit ? Math.max(0, usage.settings.dailyLimit - usage.today) : undefined;
    const reason = usage.settingsInvalid
      ? '请先修复项目预算设置。'
      : remaining === 0
        ? '本项目今日预算已用完。'
        : !agents.length
          ? '请在项目团队中启用可执行任务的成员。'
          : undefined;
    const token = randomUUID();
    for (const [key, entry] of this.offers)
      if (entry.expires < Date.now() || this.offers.size >= 32) this.offers.delete(key);
    if (!reason)
      this.offers.set(token, { binding: b, source, agents, selection: request, expires: Date.now() + 5 * 60_000 });
    return {
      token,
      agents: agents.map(({ id, images, label }) => ({ id, images, label })),
      remaining,
      reason,
      sourceHead: source.head,
      sourceRunId: source.runId,
    };
  }
  start(request: RepairRequest): RepairRecord {
    const offer = this.offers.get(request.token);
    this.offers.delete(request.token);
    if (!offer || offer.expires < Date.now()) throw Error('确认信息已失效，请重新选择修复项。');
    const { binding: b, source, agents, selection } = offer;
    const { dir, conversationId, key } = this.scope(request);
    if (b.key !== key || b.dir !== dir || b.conversationId !== conversationId) throw stale();
    const { report, origin } = this.checks.repairInput(selection.checkId);
    if (origin !== stamp(source, conversationId) || report.dir !== dir) throw stale();
    const recipient = agents.find((a) => a.id === request.agent);
    if (!recipient) throw Error('请选择已核验的执行成员。');
    let image: Uint8Array | undefined;
    if (request.attachIndex !== undefined) {
      const shot = report.steps[request.attachIndex]?.shot;
      if (!recipient.images || !selection.selected.includes(request.attachIndex) || !shot)
        throw Error('请仅选择已预览的失败项截图和支持图片的成员。');
      image = this.checks.shot(report.id, shot);
    }
    const now = Date.now(),
      id = newRunId();
    const record: RepairRecord = {
      id,
      dir,
      conversationId,
      sourceHead: source.head,
      startedAt: now,
      updatedAt: now,
      phase: 'confirming',
      message: '等待确认修复成员与范围',
      agent: recipient.id,
      selected: selection.selected,
      before: summary(report),
      files: [],
      canReplay: false,
      canReview: false,
    };
    checkedRecipient(this.sessions, record, recipient);
    const owner = this.visible();
    return this.schedule({ source, record }, async (job) => {
      const signal = job.controller.signal;
      const validate = () => this.validate(b, source, signal);
      await validate();
      const allowed = await dialog.showMessageBox(owner, {
        type: 'warning',
        message: '确认由该成员修复一次？',
        detail: [
          dir,
          source.runId ? '旧候选 ' + source.runId : '当前项目',
          source.head.slice(0, 12),
          recipient.label,
          repairGoal(record),
          image ? '会附送第 ' + (request.attachIndex! + 1) + ' 步的窗口截图。' : '不附送截图。',
          '在新的隔离工作树中修改，保留原版本。会消耗项目调用额度。成员可读取项目文件，外部服务可能收到文件内容。',
          recipient.mode === 'full' ? '当前为完全访问，原生 Agent 可以操作项目之外的文件。' : '沿用项目工具权限。',
          '修复后需再次确认启动和验收，不会自动采纳。',
        ].join('\n\n'),
        buttons: ['取消', '确认修复'],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      if (allowed.response !== 1 || signal.aborted) {
        record.phase = 'stopped';
        record.message = '已取消，未调用模型。';
        return;
      }
      await validate();
      if (this.visible() !== owner) throw stale();
      checkedRecipient(this.sessions, record, recipient);
      this.sessions.repairContext(dir, conversationId).retain();
      record.phase = 'repairing';
      record.message = '正在隔离工作树中修复，保留原版本。';
      this.store.put(job.item);
      try {
        const result = await makeRepairCandidate({
          dir,
          conversationId,
          agent: recipient.id,
          source,
          signal,
          runId: id,
          work: (cwd) => dispatchRepair(this.sessions, record, recipient, cwd, image, signal, validate),
        });
        record.candidateId = id;
        record.head = result.head;
        record.files = result.files.slice(0, 300).map((name) => redact(name));
        record.message =
          (result.files.length > 300 ? '仅列出前 300 个文件。' : '') + '新版已准备好。请关闭先前的试运行，确认后复验。';
      } finally {
        const report = await usageReport(dir, 'month').catch(() => undefined);
        if (report && this.scope(b).key === key) {
          const { calls, tokens } = usageTotals(report.records.filter((r) => r.runId === id && r.kind === 'repair'));
          record.calls = calls;
          record.tokens = tokens;
        }
      }
      record.phase = 'ready';
    });
  }

  private find(scope: RepairScope, id: string) {
    const binding = this.scope(scope);
    const item = this.store.rows(binding.key).get(id);
    if (!item || item.record.dir !== binding.dir || item.record.conversationId !== binding.conversationId)
      throw stale();
    return { binding, item };
  }
  list(scope: RepairScope) {
    const b = this.scope(scope);
    return [...this.store.rows(b.key).values()]
      .map((item) => item.record)
      .filter((r) => r.conversationId === b.conversationId && r.dir === b.dir)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((r) => {
        if (!r.candidateId || inFlight(r)) return r;
        try {
          const { cwd, d, identity } = deliveryRecord(r.candidateId);
          if (cwd === b.dir && identity === b.key && d.comparison?.head === r.head) {
            if (d.outcome === 'pending' && !d.published) return { ...r, canReview: true, canReplay: true };
            return {
              ...r,
              message: d.published ? '已采纳。撤销将恢复采纳前的原项目。' : '本次候选已经处理。',
              canReview: !!d.published,
              canReplay: false,
            };
          }
        } catch {
          /* A missing candidate cannot be silently recreated. */
        }
        return { ...r, canReview: false, canReplay: false, message: '该候选记录已失效，保留验收摘要。' };
      });
  }
  replay(scope: RepairScope, id: string, failedOnly: boolean) {
    const { binding: b, item } = this.find(scope, id);
    const { record: r, source } = item;
    if (!r.candidateId || !r.head || inFlight(r)) throw Error('当前没有可复验的候选版本。');
    this.visible();
    this.sessions.assertFree(b.dir);
    const steps = replaySteps(r.before.steps, failedOnly ? r.selected : []);
    const next = {
      ...r,
      phase: 'launching' as const,
      message: '正在核对候选版本，等待启动授权。',
      after: undefined,
      canReview: false,
      canReplay: false,
      partial: steps.length < r.before.steps.length,
      updatedAt: Date.now(),
    };
    return this.schedule({ source, record: next }, async (job) => {
      const signal = job.controller.signal;
      const record = job.item.record;
      const validate = async () => {
        await this.validate(b, source, signal);
        const current = await inspectRepairSource(b.dir, id);
        if (
          current.key !== b.key ||
          current.base !== source.base ||
          current.head !== r.head ||
          current.ref !== source.ref
        )
          throw stale();
        signal.throwIfAborted();
      };
      let check = await startReplay(this.trials, this.checks, {
        dir: b.dir,
        runId: id,
        steps,
        capture: false,
        signal,
        validate,
      });
      job.checkId = check.id;
      record.phase = 'checking';
      record.message = '正在复验原用例。';
      try {
        do {
          signal.throwIfAborted();
          check = this.checks.status(job.checkId);
          record.after = summary(check);
          if (check.endedAt !== undefined) break;
          await delay(160, undefined, { signal });
        } while (true);
      } finally {
        await waitReplayClosed(check);
      }
      await validate();
      if (
        check.phase === 'passed' &&
        check.steps.length === steps.length &&
        check.steps.every((step) => step.state === 'passed')
      ) {
        record.phase = 'passed';
        record.message = record.partial
          ? '所选范围复验通过，其余步骤未验证。'
          : '全部原步骤复验通过，请审阅改动后决定是否采纳。';
      } else {
        record.phase = check.phase === 'failed' ? 'failed' : check.phase === 'stopped' ? 'stopped' : 'incomplete';
        record.message = check.message + ' 已保留候选，未追加模型调用。';
      }
    });
  }
  private schedule(item: StoredRepair, run: (job: Active) => Promise<void>) {
    const { record, source } = item;
    this.sessions.assertFree(record.dir);
    if (this.running.has(source.key)) throw Error('当前项目已有修复或复验。');
    this.store.put(item);
    const job: Active = { item, controller: new AbortController() };
    this.running.set(source.key, job);
    job.done = this.sessions
      .withIdleProject(record.dir, async () => {
        try {
          await run(job);
        } catch (e) {
          record.phase = job.controller.signal.aborted ? 'stopped' : 'incomplete';
          record.message = record.phase === 'stopped' ? '已停止，不会重试。' : problem(e);
          if (record.after && !record.after.endedAt) {
            record.after.phase = record.phase;
            record.after.endedAt = Date.now();
            record.after.message = record.message;
            for (const step of record.after.steps)
              if (['running', 'pending'].includes(step.state)) step.state = 'attention';
          }
        } finally {
          record.updatedAt = Date.now();
          record.canReview = record.canReplay = !!record.candidateId;
          this.store.put(item);
        }
      })
      .catch(() => {
        record.phase = 'incomplete';
        record.message = '记录未能保存，请在项目运行历史中检查已有改动。';
      })
      .finally(() => {
        this.running.delete(source.key);
      });
    return record;
  }
  async control(scope: RepairScope, id: string, command: 'pause' | 'resume' | 'takeover' | 'stop' | 'clear') {
    const { binding: b, item } = this.find(scope, id);
    const job = this.running.get(b.key);
    if (command === 'clear') {
      if (job?.item === item || inFlight(item.record)) throw Error('请先结束本次修复或复验。');
      this.store.remove(b.key, id);
      return;
    }
    if (!job || job.item !== item) throw Error('操作已结束，请刷新修复记录。');
    if (command === 'stop') {
      job.controller.abort();
      await job.done;
      return;
    }
    if (!job.checkId) throw Error('请先完成验收授权。');
    if (command === 'resume') await this.validate(b, item.source, job.controller.signal);
    await this.checks.control(job.checkId, command);
  }
  get busy() {
    return this.running.size > 0;
  }
  async stopAll() {
    this.offers.clear();
    const jobs = [...this.running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
  }
}
