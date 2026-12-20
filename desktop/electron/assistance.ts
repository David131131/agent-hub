import { randomUUID } from 'node:crypto';
import {
  AssistanceDeclined,
  containsSecret,
  type Ask,
  type AssistanceReply,
  type HelpCard,
  type HelpResponse,
} from '../../src/core/assistance.js';
import { origin, verifyGitHub } from './githubAccess.js';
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
};

// A queue belongs to one open project. Only public card data crosses IPC.
export class AssistanceQueue {
  private pending = new Map<string, Pending>();
  constructor(
    private workspace: ProjectWorkspace,
    private tools?: HelpTools,
  ) {}

  readonly ask: Ask = async ({ agent, title, query, taskId }, signal) => {
    const { path, runId, activity } = this.workspace.state;
    const repo = query.kind === 'github' ? await origin(path, signal) : undefined;
    signal.throwIfAborted();
    const participant = { agent, title, taskId };
    if (query.kind === 'github') {
      const shared = [...this.pending.values()].find(
        (p) =>
          p.signal === signal && p.card.query.kind === 'github' && p.card.repo === repo && p.card.phase !== 'resuming',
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
      participants: [participant],
      phase: 'waiting',
      query,
      repo,
      direct,
      planning,
      runId: direct || planning ? undefined : (runId ?? undefined),
    };
    let accept!: Pending['accept'], reject!: Pending['reject'];
    const reply = new Promise<AssistanceReply>((yes, no) => {
      accept = yes;
      reject = no;
    });
    const cancel = () => this.finish(id, '已取消');
    this.pending.set(id, { card, signal, reply, accept, reject, cancel });
    signal.addEventListener('abort', cancel, { once: true });
    this.workspace.showRequest(card);
    return reply;
  };

  private update(entry: Pending, patch: Partial<HelpCard>) {
    if (this.pending.get(entry.card.id) !== entry) return;
    entry.card = { ...entry.card, ...patch };
    this.workspace.showRequest(entry.card);
  }
  private finish(id: string, summary: string, reply?: AssistanceReply) {
    const entry = this.pending.get(id);
    if (!entry) return;
    entry.signal.removeEventListener('abort', entry.cancel);
    this.pending.delete(id);
    this.workspace.closeRequest(id, summary);
    if (reply) entry.accept(reply);
    else entry.reject(new AssistanceDeclined());
  }

  async respond(input: HelpResponse) {
    const entry = this.pending.get(input.id);
    if (!entry || entry.card.phase !== 'waiting' || entry.signal.aborted)
      throw new Error('请求已处理或不属于当前任务。');
    const { card, signal } = entry;
    const { query, id } = card;
    const { action, text = '', selection = [], file } = input;
    const dir = this.workspace.state.path;
    if (action === 'decline') {
      this.finish(id, '已停止此项');
      return;
    }
    let reply: AssistanceReply;
    let summary: string;
    if (query.kind === 'github') {
      if (action === 'skip') {
        reply = { text: '用户要求跳过本次推送和其他 GitHub 写操作，仅保留本地成果。请如实标明未推送。' };
        summary = '保留本地成果，跳过推送';
      } else if (action === 'login' || action === 'switch') {
        if (!this.tools) throw new Error('当前环境无法启动登录。');
        this.update(entry, { phase: 'checking', verified: false, info: '正在打开官方登录流程…' });
        try {
          const result = await this.tools.login(action === 'switch');
          this.update(entry, {
            phase: 'waiting',
            info: result.ok ? '请在终端完成操作，再点击「验证并继续」。' : result.message,
          });
        } catch {
          this.update(entry, { phase: 'waiting', info: '请在终端执行 gh auth login，再返回验证。' });
        }
        return;
      } else if (action === 'verify') {
        this.update(entry, { phase: 'checking', info: '正在核对 GitHub 账号和仓库权限…' });
        try {
          const verified = await (this.tools?.verify ?? verifyGitHub)(dir, card.repo, signal);
          signal.throwIfAborted();
          summary = '已验证账号 ' + verified.login + (card.repo ? ' · ' + card.repo : '');
          const info = summary + '。' + verified.detail;
          if (!card.repo) {
            this.update(entry, { phase: 'waiting', info, verified: true });
            return;
          }
          reply = {
            text: info + ' 登录不代表新增授权。只继续用户原本要求的操作，先检查实际 Git 目标、凭据与远程状态。',
          };
        } catch (error) {
          this.update(entry, { phase: 'waiting', info: (error as Error).message });
          return;
        }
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
      if (query.kind === 'permission') {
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
        reply = { text: value || '用户已完成操作，请先核实后再继续。' };
        summary = chosen.length ? '已选择 ' + chosen.join('、').slice(0, 110) : value ? '已补充资料' : '用户已处理';
      }
    }
    signal.throwIfAborted();
    this.update(entry, { phase: 'resuming', info: '正在继续执行…' });
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (!signal.aborted) this.finish(id, summary, reply);
  }
}
