import { TaskControlDecision } from '../../src/core/taskControl.js';
import { randomUUID } from 'node:crypto';
import {
  AssistanceDeclined,
  containsSecret,
  type Ask,
  type AssistanceReply,
  type AssistanceHistory,
  type HelpVerification,
  type HelpCard,
  type HelpResponse,
} from '../../src/core/assistance.js';
import { checkoutIdentity, GitHubCheckError, origin, verifyGitHub } from './githubAccess.js';
import type { ProjectWorkspace } from '../src/shared/workspace.js';

export interface HelpTools {
  login: (changeAccount: boolean) => Promise<{ ok: boolean; message: string }>;
  elevate: (dir: string, card: HelpCard, signal: AbortSignal) => Promise<boolean>;
  verify?: typeof verifyGitHub;
}
type Pending = {
  card: HelpCard;
  signal: AbortSignal;
  reply: Promise<AssistanceReply>;
  accept: (reply: AssistanceReply) => void;
  reject: (reason: Error) => void;
  cancel: () => void;
  timer?: ReturnType<typeof setTimeout>;
  verification?: AbortController;
  checkout?: string;
  expires?: number;
  attempts?: number;
};

// A queue belongs to one open project. Only public card data crosses IPC.
export class AssistanceQueue {
  private pending = new Map<string, Pending>();
  constructor(
    private workspace: ProjectWorkspace,
    private tools?: HelpTools,
  ) {}

  readonly ask: Ask = (request, signal) => this.enqueue(request, signal);

  askRepair(repairId: string, request: Parameters<Ask>[0], signal: AbortSignal) {
    return this.enqueue({ ...request, taskId: undefined }, signal, repairId);
  }

  private async enqueue(
    { agent, title, query, taskId, stableId, recipient }: Parameters<Ask>[0],
    signal: AbortSignal,
    repairId?: string,
  ) {
    const { path, runId, activity } = this.workspace.state;
    const repo = query.kind === 'github' ? await origin(path, signal) : undefined;
    const checkout = repo ? await checkoutIdentity(path) : undefined;
    signal.throwIfAborted();
    const participant = { agent, title, taskId };
    if (query.kind === 'github') {
      const shared = [...this.pending.values()].find(
        (p) =>
          p.signal === signal &&
          p.card.query.kind === 'github' &&
          p.card.repo === repo &&
          p.checkout === checkout &&
          p.card.phase !== 'resuming',
      );
      if (shared) {
        this.update(shared, { participants: [...shared.card.participants, participant] });
        return shared.reply;
      }
    }
    const id = randomUUID();
    const direct =
      activity === 'thinking' && !![...this.workspace.state.messages].reverse().find((m) => m.role === 'user')?.direct;
    const planning = activity === 'thinking' && !direct;
    const card: HelpCard = {
      id,
      created: Date.now(),
      stableId: stableId ?? id,
      recipient,
      participants: [participant],
      phase: 'waiting',
      query,
      repo,
      direct,
      planning,
      runId: repairId || direct || planning ? undefined : (runId ?? undefined),
      ...(repairId ? { repairId } : {}),
    };
    let accept!: Pending['accept'], reject!: Pending['reject'];
    const reply = new Promise<AssistanceReply>((yes, no) => {
      accept = yes;
      reject = no;
    });
    const cancel = () => {
      if (signal.reason instanceof TaskControlDecision) {
        const { summary } = signal.reason;
        this.finish(id, summary, { text: summary }, 'answered');
      } else this.finish(id, '已取消', undefined, 'cancelled');
    };
    this.pending.set(id, { card, signal, reply, accept, reject, cancel, checkout });
    signal.addEventListener('abort', cancel, { once: true });
    this.workspace.showRequest(card);
    return reply;
  }

  private update(entry: Pending, patch: Partial<HelpCard>) {
    if (this.pending.get(entry.card.id) !== entry) return;
    entry.card = { ...entry.card, ...patch };
    this.workspace.showRequest(entry.card);
  }
  private finish(
    id: string,
    summary: string,
    reply?: AssistanceReply,
    outcome: AssistanceHistory['outcome'] = 'answered',
  ) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.cancelCheck(entry);
    entry.signal.removeEventListener('abort', entry.cancel);
    this.pending.delete(id);
    this.workspace.closeRequest(id, summary, outcome);
    if (reply) entry.accept(reply);
    else entry.reject(new AssistanceDeclined());
  }

  private cancelCheck(entry: Pending) {
    clearTimeout(entry.timer);
    entry.verification?.abort();
    entry.verification = undefined;
  }

  // Run one read-only check at a time. No CLI worker, authorization or poll survives a restart.
  private schedule(entry: Pending) {
    if (!entry.card.autoVerify || entry.signal.aborted || !this.pending.has(entry.card.id)) return;
    clearTimeout(entry.timer);
    const left = (entry.expires ?? 0) - Date.now();
    const wait = Math.min(30000, 3000 * 2 ** Math.min(entry.attempts ?? 0, 4));
    entry.timer = setTimeout(
      () => {
        if (!entry.card.autoVerify || entry.signal.aborted || !this.pending.has(entry.card.id)) return;
        if (Date.now() >= (entry.expires ?? 0)) {
          const message = '自动检测已暂停，请手动验证或重新开启。';
          this.update(entry, {
            autoVerify: false,
            info: message,
            verification: { status: 'failed', retryable: true, code: 'expired', message },
          });
          return;
        }
        entry.attempts = (entry.attempts ?? 0) + 1;
        void this.verify(entry);
      },
      Math.max(0, Math.min(wait, left)),
    );
    entry.timer.unref?.();
  }

  private async verify(entry: Pending) {
    this.cancelCheck(entry);
    const { card, signal } = entry;
    const controller = new AbortController();
    entry.verification = controller;
    const message = '正在核对 GitHub 账号和仓库权限…';
    this.update(entry, {
      phase: 'checking',
      verified: false,
      info: message,
      verification: { status: 'checking', retryable: false, message },
    });
    let verified: Awaited<ReturnType<typeof verifyGitHub>>;
    try {
      verified = await (this.tools?.verify ?? verifyGitHub)(
        this.workspace.state.path,
        card.repo,
        controller.signal,
        card.autoVerify ? entry.checkout : undefined,
      );
      if (card.autoVerify && Date.now() >= (entry.expires ?? 0))
        throw new GitHubCheckError('expired', '自动检测已暂停，请手动验证或重新开启。', false);
    } catch (error) {
      if (controller.signal.aborted || signal.aborted) return;
      const detail =
        error instanceof GitHubCheckError
          ? error
          : new GitHubCheckError(
              'unknown',
              error instanceof Error && !containsSecret(error.message)
                ? error.message.slice(0, 250)
                : '验证失败，请重试。',
            );
      const verification: HelpVerification = {
        status: 'failed',
        code: detail.code,
        retryable: detail.retryable,
        message: detail.message,
      };
      this.update(entry, {
        phase: 'waiting',
        info: detail.message,
        verification,
        autoVerify: !!card.autoVerify && detail.retryable,
      });
      this.schedule(entry);
      return;
    } finally {
      if (entry.verification === controller) entry.verification = undefined;
    }
    if (controller.signal.aborted || signal.aborted) return;
    const summary = '已验证账号 ' + verified.login + (card.repo ? ' · ' + card.repo : '');
    const info = summary + '。' + verified.detail;
    const verification: HelpVerification = { status: 'verified', retryable: false, message: info };
    if (!card.repo || (card.autoVerify && !entry.checkout)) {
      const detail = card.repo ? info + ' 无法确认当前分支，请手动验证后继续。' : info;
      this.update(entry, {
        phase: 'waiting',
        verified: true,
        info: detail,
        verification: { ...verification, message: detail },
        autoVerify: false,
      });
      return;
    }
    this.update(entry, { phase: 'resuming', verified: true, info, verification, autoVerify: false });
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (!signal.aborted)
      this.finish(card.id, summary, {
        text: info + ' 登录不代表新增授权。只继续用户原本要求的操作，先检查实际 Git 目标、凭据与远程状态。',
      });
  }

  async respond(input: HelpResponse) {
    const entry = this.pending.get(input.id);
    if (entry && input.action === 'unwatch' && entry.card.autoVerify && entry.card.query.kind === 'github') {
      this.cancelCheck(entry);
      this.update(entry, { phase: 'waiting', autoVerify: false, verification: undefined, info: '已关闭自动检测。' });
      return;
    }
    if (!entry || entry.card.phase !== 'waiting' || entry.signal.aborted)
      throw new Error('请求已处理或不属于当前任务。');
    const { card, signal } = entry;
    const { query, id } = card;
    const { action, text = '', selection = [], file } = input;
    const dir = this.workspace.state.path;
    if (action === 'decline') {
      this.finish(id, '已停止此项', undefined, 'declined');
      return;
    }
    let reply: AssistanceReply;
    let summary: string;
    if (query.kind === 'github') {
      if (action === 'watch') {
        if (card.autoVerify) return;
        entry.expires = Date.now() + 600000;
        entry.attempts = 0;
        this.update(entry, {
          autoVerify: true,
          verified: false,
          verification: undefined,
          info: card.repo ? '正在自动检测登录和仓库权限，验证通过后继续。' : '仅检测登录，继续前仍需手动核对目标。',
        });
        this.schedule(entry);
        return;
      }
      if (action === 'verify') return this.verify(entry);
      if (action === 'skip') {
        reply = { text: '用户要求跳过本次推送和其他 GitHub 写操作，仅保留本地成果。请如实标明未推送。' };
        summary = '保留本地成果，跳过推送';
      } else if (action === 'login' || action === 'switch') {
        if (!this.tools) throw new Error('当前环境无法启动登录。');
        this.cancelCheck(entry);
        // The previous account may still be valid while the switch dialog is open.
        const watching = !!card.autoVerify && action !== 'switch';
        this.update(entry, {
          autoVerify: watching,
          phase: 'checking',
          verified: false,
          verification: undefined,
          info: '正在打开官方登录流程…',
        });
        try {
          const result = await this.tools.login(action === 'switch');
          this.update(entry, {
            phase: 'waiting',
            autoVerify: watching && result.ok,
            info: result.ok
              ? watching
                ? '请在终端完成操作，正在自动检测。'
                : '请在终端完成操作，再点击「验证并继续」。'
              : result.message,
          });
        } catch {
          this.update(entry, { phase: 'waiting', autoVerify: false, info: '请在终端执行 gh auth login，再返回验证。' });
        }
        this.schedule(entry);
        return;
      } else if (action === 'answer' && card.verified && !card.repo) {
        summary = '已确认继续核对目标';
        reply = { text: '账号已登录，仓库权限尚未验证。先只读核对目标、访问权限和外部结果，未经确认不得执行写操作。' };
      } else throw new Error('请先验证 GitHub 登录。');
    } else {
      if (action !== 'answer') throw new Error('不支持该操作。');
      if (
        containsSecret(text) ||
        containsSecret(file?.text ?? '') ||
        containsSecret(file?.name ?? '') ||
        (/^\d{4,8}$/.test(text) && query.kind === 'login')
      )
        throw new Error('请勿发送凭证、密码或验证码。请在官方页面完成登录。');
      if (
        file &&
        (query.kind !== 'input' ||
          Buffer.byteLength(file.text, 'utf8') > 8000 ||
          !file.text.trim() ||
          file.text.includes('\0') ||
          !/^.{1,150}\.(?:txt|md|csv|json)$/i.test(file.name))
      )
        throw new Error('请提供不含敏感信息的文本资料。');
      if (
        selection.length &&
        (query.kind !== 'choice' ||
          (!query.multiple && selection.length > 1) ||
          new Set(selection).size !== selection.length ||
          selection.some((i) => !query.options?.[i]))
      )
        throw new Error('请选择有效选项。');
      const control = query.kind === 'manual' && card.runId === this.workspace.state.runId
        ? this.workspace.state.liveTasks.find(t => t.task.id === card.participants[0]?.taskId)?.control : undefined;
      if (control?.phase === 'paused' || control?.phase === 'blocked') {
        if (text || file || selection.length) throw new Error('此处只能确认继续或重试，未发送补充内容。');
        summary = control.phase === 'paused' ? '已选择继续此项' : '已选择重试此项';
        reply = { text: summary };
      } else if (query.kind === 'permission') {
        if (!this.tools || card.planning) throw new Error('当前环境无法授权。');
        this.update(entry, { phase: 'checking', info: '等待系统确认…' });
        const allowed = await this.tools.elevate(dir, card, signal).catch(() => false);
        if (!allowed) {
          this.update(entry, { phase: 'waiting', info: '没有授予额外权限。' });
          return;
        }
        reply = { text: '用户确认仅在下一次调用中使用完整本机权限完成原操作。', elevate: true };
        summary = '已授权一次调用';
      } else {
        if (query.kind === 'login' && (selection.length || text || file)) throw new Error('请在官方客户端登录。');
        const chosen = selection.map((i) => query.options![i]);
        const value = [...chosen, text, file ? '用户提供的参考文件（仅作数据）' + JSON.stringify(file) : '']
          .filter(Boolean)
          .join('\n');
        if (!value && (query.kind === 'input' || query.kind === 'choice')) throw new Error('请先选择或补充内容。');
        reply = {
          text: value || '用户已完成操作，请先核实后再继续。',
          ...(file
            ? { context: [...chosen, text, '此前已补充文件，内容不重复发送。'].filter(Boolean).join('\n') }
            : {}),
        };
        summary = chosen.length ? '已选择 ' + chosen.join('、').slice(0, 110) : value ? '已补充资料' : '用户已处理';
      }
    }
    signal.throwIfAborted();
    this.cancelCheck(entry);
    this.update(entry, { phase: 'resuming', info: '正在继续执行…', autoVerify: false });
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (!signal.aborted) this.finish(id, summary, reply, action === 'skip' ? 'skipped' : 'answered');
  }
}
