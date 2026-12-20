import { AssistanceDeclined, type Ask, type Interaction } from './assistance.js';
import { ApprovalDenied } from './permissions.js';
import { assertProject } from './projectIdentity.js';
import { leadRecipient } from './leadRecipient.js';
import { agentMeta, isLocalAgent, providerId, supportsRole } from './registry.js';
import { BudgetExceeded, checkBudget, usageSettings } from './usageStore.js';
import { remainingQuota } from './quotaCache.js';
import { diagnoseTaskFailure } from './retry.js';
import { TaskControlDecision, type TaskAction, type TaskControlState, type TaskIssue } from './taskControl.js';
import type { ExecuteOptions } from './executor.js';
import type { AgentId, AgentRunResult } from './types.js';

type Recipient = { agent: AgentId; fingerprint: string; model?: string; service?: string };
type Decision = { action: TaskAction; target: Recipient };

interface Context {
  runId: string;
  taskId: string;
  projectKey: string;
  opts: ExecuteOptions;
  available: () => Set<AgentId>;
  disabled?: string;
}

/** An attempt owns an abort signal, never a second writer. Changing the worker
 * first cancels the old CLI and waits for its actual completion. */
export class TaskRescue {
  private revoke?: () => void;
  private expected?: Recipient;
  private active?: (decision: Decision) => void;
  private readonly parent: AbortSignal;
  private sensitive = false;

  constructor(private env: Context) {
    this.parent = env.opts.signal ?? new AbortController().signal;
  }

  get enabled() {
    return !this.env.disabled;
  }

  identity(agent: AgentId) {
    const { model, fingerprint } = this.expected ?? this.recipient(agent);
    return { model, fingerprint };
  }

  private recipient(agent: AgentId): Recipient {
    const { recipient, service } = leadRecipient(this.env.opts.config, agent);
    return { agent, ...recipient, service: service ?? agentMeta(agent).provider };
  }

  private writable(agent: AgentId) {
    const { opts, available } = this.env;
    const { config, adapters } = opts;
    if (!config.enabledAgents.includes(agent) || !supportsRole(agent, 'worker') || !available().has(agent) ||
      adapters[agent]?.id !== agent || (config.workMode === 'local-only' && !isLocalAgent(agent))) return false;
    const settings = config.agents[providerId(agent)];
    if ('workerSandbox' in settings && settings.workerSandbox === 'read-only') return false;
    const quota = remainingQuota(config);
    return (quota[providerId(agent)] ?? quota[agent]) !== 0;
  }

  private verify(target: Recipient) {
    this.parent.throwIfAborted();
    const { opts, projectKey } = this.env;
    assertProject(opts.cwd, projectKey);
    if (!this.writable(target.agent) || this.recipient(target.agent).fingerprint !== target.fingerprint)
      throw new Error('执行成员或模型已变化，请核对接收方后再操作。');
    if (usageSettings(opts.cwd).mode === 'local-only' && !isLocalAgent(target.agent))
      throw new Error('仅本地模式不允许交给该成员。');
    checkBudget(opts.cwd);
  }

  /** Recheck after the old process has exited, slot acquisition and any approval dialog. */
  beforeDispatch(agent: AgentId) {
    if (!this.enabled || !this.expected) return;
    if (this.expected.agent !== agent) throw new Error('任务接收方已变化。');
    this.verify(this.expected);
  }

  private show(
    agent: AgentId,
    phase: TaskControlState['phase'],
    reason?: string,
    select?: (intent: Decision) => void,
    issue?: TaskIssue,
  ) {
    this.revoke?.();
    const { opts, taskId, runId } = this.env;
    const actions: TaskAction[] = [];
    const others: Recipient[] = [];
    const current = this.expected ?? this.recipient(agent);
    if (select) {
      actions.push(phase === 'running' ? 'pause' : phase === 'paused' ? 'resume' : 'retry', 'stop');
      if (this.sensitive) reason = '协助答复仅限原成员，无法换人。';
      else if (opts.permissions?.mode === 'full') reason = '完整权限只适用于原执行成员，无法直接转交。';
      else if (issue?.kind !== 'budget') {
        for (const id of this.env.available()) {
          if (id !== agent && this.writable(id)) others.push(this.recipient(id));
        }
        if (others.length) actions.push('handoff');
      }
    }
    const { control, revoke } = opts.controls!.offer({
      runId, taskId, agent, phase, actions, reason, issue,
      targets: others.map(({ agent, model, service }) => ({ agent, model, service })),
    }, ({ action, agent: next }) => {
      this.parent.throwIfAborted();
      const target = next ? others.find((r) => r.agent === next) : current;
      if (!target || !select) throw new Error('当前阶段不支持此操作。');
      if (action !== 'stop' && action !== 'pause') this.verify(target);
      select({ action, target });
    });
    this.revoke = revoke;
    opts.onEvent?.({ type: 'task-control', taskId, control });
  }

  disable(agent: AgentId, reason: string) {
    this.show(agent, 'disabled', this.env.disabled ?? reason);
  }

  ordinaryAssistance(agent: AgentId) {
    this.sensitive = true;
    this.disable(agent, '请先处理当前协助卡，协助答复不会转交其他成员。');
  }

  answered(agent: AgentId) {
    if (this.active && !this.parent.aborted) this.show(agent, 'running', undefined, this.active);
  }

  async attempt(agent: AgentId, work: (signal: AbortSignal) => Promise<AgentRunResult>) {
    const controller = new AbortController();
    const signal = AbortSignal.any([this.parent, controller.signal]);
    let intent: Decision | undefined;
    const start = Date.now();
    this.expected ??= this.recipient(agent);
    this.active = (command) => {
      intent = command;
      this.show(agent, command.action === 'stop' ? 'stopping' : 'pausing', '等待本轮进程退出，保留隔离副本。');
      controller.abort();
    };
    let result: AgentRunResult;
    try {
      this.show(agent, 'running', undefined, this.active);
      signal.throwIfAborted();
      result = await work(signal);
    } catch (err) {
      if (err instanceof AssistanceDeclined || err instanceof ApprovalDenied || this.parent.aborted) throw err;
      const error = err instanceof Error ? err.message : String(err);
      result = { ok: false, text: '', error, durationMs: Date.now() - start, exitCode: null, stdout: '', stderr: '' };
      // A thrown internal validation error (changed branch, changed identity,
      // failed checkpoint) is not permission to restart the worker.
      if (!intent && diagnoseTaskFailure(result)?.kind === 'failure') throw err;
      if (err instanceof BudgetExceeded) result.dispatched = false;
    } finally {
      this.active = undefined;
      this.revoke?.();
    }
    this.parent.throwIfAborted();
    if (intent?.action === 'stop') throw new AssistanceDeclined();
    return { result, intent };
  }

  /** One decision can arrive from either the assistance card or the board. */
  async wait(request: Interaction, ask: Ask, issue?: TaskIssue): Promise<Decision> {
    const controller = new AbortController();
    const signal = AbortSignal.any([this.parent, controller.signal]);
    const { agent } = request;
    const target = this.expected ?? this.recipient(agent);
    const fallback = issue ? 'retry' : 'resume';
    this.parent.throwIfAborted();
    let intent: Decision | undefined;
    let rejectOnAbort!: (reason: unknown) => void;
    const abort = () => rejectOnAbort(signal.reason);
    const interrupted = new Promise<never>((_, reject) => {
      rejectOnAbort = reject;
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const answer = ask(request, signal);
      this.show(agent, issue ? 'blocked' : 'paused',
        '原进程已退出，继续时从当前隔离副本重新派发。',
        (command) => {
          intent = command;
          if (command.action === 'stop') controller.abort();
          else controller.abort(new TaskControlDecision(
            command.action === 'handoff' ? 'handoff' : fallback, command.target.agent,
          ));
        }, issue);
      await Promise.race([answer, interrupted]);
    } catch (err) {
      if (!intent || this.parent.aborted) throw err;
    } finally {
      signal.removeEventListener('abort', abort);
      this.disable(agent, '正在核对工作目录和执行成员。');
    }
    this.parent.throwIfAborted();
    if (intent?.action === 'stop') throw new AssistanceDeclined();
    return intent ?? { action: fallback, target };
  }

  confirm(decision: Decision) {
    this.verify(decision.target);
    this.expected = decision.target;
  }
}
