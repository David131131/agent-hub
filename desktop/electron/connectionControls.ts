import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, hubHome } from '../../src/core/configFiles.js';
import { AGENT_IDS, agentMeta, isProvider, type ProviderId } from '../../src/core/registry.js';
import type { ActionFeedback, AgentSnapshot, ConnectionAction, ConnectionProgress } from '../src/shared/types.js';
import { saveDshKey } from './dshAccount.js';

export type NativeProvider = 'claude' | 'codex' | 'gemini' | 'dsh' | 'kimi';
type Setup = 'install' | 'login';
type Result = ActionFeedback & { status?: AgentSnapshot };
type Job = { controller: AbortController; progress: ConnectionProgress };
interface Options {
  inspect(id: ProviderId): Promise<AgentSnapshot>;
  confirm(id: ProviderId, action: 'install' | 'dshKey', signal: AbortSignal): Promise<boolean>;
  setup(id: NativeProvider, action: Setup, signal: AbortSignal, progress: (message: string, code?: string) => void): Promise<ActionFeedback>;
  guard(): void;
  changed(id: ProviderId, paused: boolean): void;
}
const failure = (message: string): Result => ({ ok: false, message });
const success = (message: string, status?: AgentSnapshot): Result => ({ ok: true, message, status });
const cancelled = () => failure('已取消。');

// Keep the list separate from team files and credential storage. Preserve existing
// installations until the user opts out. Corrupt preferences cannot silently turn on accounts.
export class ConnectionControls {
  private readonly jobs = new Map<ProviderId, Job>();
  private paused = new Set<ProviderId>();
  private invalid = false;
  constructor(private readonly options: Options, private readonly path = join(hubHome(), 'desktop-connections.json')) {
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      if (!stat.isFile() || stat.size > 16384) throw Error();
      const value = JSON.parse(readFileSync(path, 'utf8'));
      if (value?.version !== 1 || !Array.isArray(value.disabled) || !value.disabled.every(isProvider)) throw Error();
      this.paused = new Set(value.disabled);
    } catch {
      this.paused = new Set(AGENT_IDS);
      this.invalid = true;
    }
  }
  disabled(id: ProviderId) { return this.paused.has(id); }
  progress(id: ProviderId) {
    const job = this.jobs.get(id);
    return job && !job.controller.signal.aborted ? job.progress : null;
  }
  cancelAll() { for (const job of this.jobs.values()) job.controller.abort(); }

  private set(id: ProviderId, disabled: boolean) {
    if (this.invalid) return failure('连接偏好文件损坏，已暂停所有连接。请恢复 desktop-connections.json 后重启。');
    const next = new Set(this.paused);
    if (disabled) next.add(id);
    else next.delete(id);
    if (next.size !== this.paused.size) {
      try { atomicJson(this.path, { version: 1, disabled: [...next] }); }
      catch { return failure('无法保存连接状态，请检查本机存储权限。'); }
      this.paused = next;
    }
    this.options.changed(id, disabled);
    return success(disabled ? '已关闭，保留原有登录和会话。' : '已启用。');
  }

  async action(id: ProviderId, action: ConnectionAction, key?: string): Promise<Result> {
    const prior = this.jobs.get(id);
    if (action === 'cancel' || action === 'disable') {
      prior?.controller.abort();
      return action === 'disable' ? this.set(id, true) : success('已取消。');
    }
    if (prior) return failure('该连接正在处理，请稍后再试。');
    if (this.invalid) return this.set(id, true);
    const controller = new AbortController();
    const { signal } = controller;
    const job: Job = { controller, progress: { message: '正在检查连接…' } };
    this.jobs.set(id, job);
    const update = (message: string, code?: string) => {
      if (!signal.aborted && job === this.jobs.get(id)) job.progress = {message, code};
    };
    try {
      if (action === 'inspect') {
        const status = await this.options.inspect(id);
        return signal.aborted ? cancelled() : success('检测完成。', status);
      }
      const native = !agentMeta(id).connection;
      if (action === 'enable') {
        // Inspect again after installation or authentication. No paid ping or automatic test.
        const status = native ? await this.options.inspect(id) : undefined;
        if (signal.aborted) return cancelled();
        if (status && (!status.installed || status.auth === 'missing'))
          return { ok: false, status, message: !status.installed ? '请先安装或更新官方工具。' :
            id === 'dsh' ? '请先配置 DeepSeek 密钥。' : '请先完成官方登录。' };
        const result = this.set(id, false);
        return result.ok ? success(result.message, status) : result;
      }
      if (!native || (action === 'login' && id === 'dsh')) return failure('请在对应的服务设置中配置连接。');
      this.options.guard();
      if (action === 'install' || action === 'dshKey') {
        update('等待确认…');
        if (!(await this.options.confirm(id, action, signal)) || signal.aborted) return cancelled();
        this.options.guard();
        if (action === 'dshKey') {
          if (id !== 'dsh' || !key) return failure('请填写 DeepSeek 密钥。');
          try { saveDshKey(key); }
          catch { return failure('未保存密钥。请检查系统是否已指定密钥，以及 DSH 用户目录和已有文件权限。'); }
          return success('已写入本机 DSH 用户配置，尚未调用模型。');
        }
      }
      update(action === 'install' ? '正在安装官方工具…' : '等待官方授权…');
      const result = await this.options.setup(id as NativeProvider, action, signal, update);
      return signal.aborted ? cancelled() : result;
    } catch {
      return signal.aborted ? cancelled() : failure('操作未完成，请确认项目任务已结束、服务可用后重试。');
    } finally {
      this.jobs.delete(id);
    }
  }
}
