import { schedule } from '../core/scheduling.js';
import { deliverySummary } from '../core/delivery.js';
import pc from 'picocolors';
import type { AgentId, AgentStatus, HubEvent, Plan, RunResult, TaskResult } from '../core/index.js';
import type { HubConfig } from '../core/index.js';
import { pickMode, type IsolationMode, previewAssignments, RoutingPool } from '../core/index.js';

import { agentMeta, isProvider, providerId } from '../core/registry.js';
export const tag = (a: AgentId) => pc[agentMeta(a).terminalColor](`[${a}]`);
export const info = (s: string) => console.log(pc.dim(s));
export const warn = (s: string) => console.log(pc.yellow(`⚠ ${s}`));
export const error = (s: string) => console.error(pc.red(`✖ ${s}`));
export const ok = (s: string) => console.log(pc.green(`✔ ${s}`));

export function printStatuses(statuses: AgentStatus[], installHints: Partial<Record<AgentId, string>>) {
  for (const s of statuses) {
    if (!isProvider(s.id)) continue;
    const connection = agentMeta(s.id).connection;
    const state = connection ? (s.auth === 'missing' ? pc.yellow('未连接') : s.auth === 'ok' ? pc.green('可用') : pc.yellow('已配置，未测试')) : !s.installed
      ? pc.red('未安装')
      : s.auth === 'ok'
        ? pc.green('可用')
        : s.auth === 'missing'
          ? pc.red('未登录')
          : pc.yellow('已安装（登录状态未知）');
    console.log(`${tag(s.id)} ${pc.bold(s.name)}  ${state}${s.version ? pc.dim(`  ${s.version}`) : ''}`);
    const members = statuses.filter(member => member.id !== s.id && providerId(member.id) === s.id);
    if (members.length) info('    项目成员 ' + members.map(member => {
      if (!s.pingTarget) return member.id;
      return member.id + (member.pingPassed ? '（已测试）' : '（未测试）');
    }).join('、'));
    if (s.pingModel) info('    本次测试的模型 ' + s.pingModel);
    if (s.detail) info(`    ${s.detail}`);
    if (connection) continue;
    if (!s.installed) info(`    安装：agent-hub install ${s.id}   （${installHints[s.id]}）`);
    else if (s.auth !== 'ok') info(`    登录：agent-hub login ${s.id}   确认能用：agent-hub doctor --ping`);
  }
}

export async function printPlan(plan: Plan, config: HubConfig, available: Set<AgentId>, cwd: string, mode?: IsolationMode) {
  const isolation = mode ?? await pickMode(cwd, 'auto', () => {});
  const signals = await new RoutingPool().snapshot(cwd, config);
  if (isolation === 'in-place') signals.slotLimit = 1;
  const { waves, collisions } = schedule(plan);
  const preview = previewAssignments(waves, config, available, signals);
  console.log();
  console.log(pc.bold(`📋 计划：${plan.summary || plan.goal}`));
  if (collisions.length) info('已错开对同一文件的写入：' + collisions.join('、'));
  for (const t of plan.tasks) {
    const a = preview.get(t.id)!;
    const who = a.noneAvailable ? pc.red(`[${a.reason}]`) : `${tag(a.agent)} ${pc.dim(a.reason)}`;
    const deps = t.dependsOn.length ? pc.dim(`  ← 依赖 ${t.dependsOn.join(', ')}`) : '';
    console.log(`  ${pc.bold(t.id)} ${who} ${t.title} ${pc.dim(`(${t.type})`)}${deps}`);
  }
  console.log();
}

/** Prints run progress. Raw agent output is shown only with --verbose (it is always in the log). */
export function eventPrinter(verbose: boolean) {
  return (e: HubEvent) => {
    switch (e.type) {
      case 'run-start':
        info(`运行 ${e.runId}（${e.mode === 'worktree' ? '并行，每个 agent 在独立副本里工作' : '在原目录依次执行'}）`);
        info(`日志：${e.logDir}`);
        break;
      case 'progress':
        info(e.message);
        break;
      case 'warn':
        warn(e.message);
        break;
      case 'wave-start':
        console.log(pc.bold(`\n▶ 第 ${e.index + 1}/${e.total} 批：${e.tasks.map((t) => t.id).join(', ')}`));
        break;
      case 'task-start':
        console.log(`  ${tag(e.agent)} 开始 ${e.taskId}「${e.title}」 ${pc.dim(e.reason)}`);
        break;
      case 'task-output':
        if (verbose) process.stdout.write(pc.dim(e.chunk));
        break;
      case 'plan-review': {
        const r = e.review;
        const describe = r.status === 'applied' ? '已调整后续计划' : '保留原计划';
        info(`第 ${r.afterWave} 批后 · ${r.agent} · ${describe} · ${r.reason}`);
        for (const change of r.changes) {
          if (change.note) info(`  ${change.taskId} · ${change.note}`);
          if (change.addDependencies.length) info(`  ${change.taskId} · 新增依赖 ${change.addDependencies.join('、')}`);
        }
        break;
      }
      case 'task-retry': {
        const r = e.retry;
        const action = r.started ? '开始重试' : `${r.reason}，${r.delayMs / 1000} 秒后重试`;
        warn(`${e.taskId} · ${r.agent} · ${action}（${r.number}/${r.limit}）`);
        break;
      }
      case 'task-handoff':
        warn(`${e.taskId}：${e.fromAgent} 额度不足，已交接给 ${e.toAgent} 接力继续`);
        break;
      case 'task-prepared':
        info(`${e.taskId} 已完成修改，等待合并`);
        break;
      case 'task-done':
        printTaskDone(e.result);
        break;
      case 'merge':
        if (e.ok) info(`    ↳ ${e.taskId} ${e.detail}`);
        else warn(`${e.taskId} ${e.detail}`);
        break;
      case 'run-done':
        break;
    }
  };
}

function printTaskDone(r: TaskResult) {
  const secs = (r.durationMs / 1000).toFixed(0);
  if (r.status === 'cancelled') return warn(r.task.id + ' 已取消');
  if (r.status === 'done') {
    console.log(`  ${tag(r.agent)} ${pc.cyan('任务产物已记录')} ${r.task.id}  ${pc.dim(`${secs}s，改动 ${r.filesChanged.length} 个文件`)}`);
  } else if (r.status === 'skipped') {
    console.log(`  ${tag(r.agent)} ${pc.dim('跳过')} ${r.task.id}  ${pc.dim(r.error ?? '')}`);
  } else {
    console.log(`  ${tag(r.agent)} ${pc.red('失败')} ${r.task.id}  ${pc.dim(firstLine(r.error))}`);
  }
}

const firstLine = (s?: string) => (s ?? '').split('\n').find((l) => l.trim()) ?? '';

export function printRunSummary(run: RunResult) {
  const done = run.results.filter((r) => r.ok).length;
  console.log();
  (run.ok ? ok : warn)(`${done}/${run.results.length} 个任务完成`);
  const retries = run.results.reduce((n,r) => n + (r.retries?.filter(a => a.started).length ?? 0), 0);
  if (retries) info(`本次共自动重试 ${retries} 次`);
  if (run.retryOf) info(`本次重跑来自 ${run.retryOf}`);
  for (const r of run.results.filter((r) => r.keptBranch)) info(`  ${r.task.id} 的改动保留在分支 ${r.keptBranch}`);
  for (const r of run.results) if (r.keptWorktree) info('保留目录 · ' + r.keptWorktree);
  if (run.delivery) {
    const d = run.delivery;
    (run.ok && d.verification.status === 'passed' ? ok : warn)(deliverySummary(d));
    for (const c of d.verification.checks) {
      info(`  ${c.name} · ${{ passed: '通过', failed: '失败', existing: '已有问题', skipped: '未验证' }[c.state]}`);
      if (c.state !== 'passed' && c.detail) warn(c.detail);
    }
    if (d.error) warn(d.error);
    if (d.candidateDir) info('候选目录 · ' + d.candidateDir);
    info(`改动 ${d.verification.files.length} 个文件 · 修复 ${d.verification.repairs.length} 轮`);
  }
  if (run.startSha) info(`比较本次改动：git diff ${run.startSha.slice(0, 10)} ${run.delivery?.candidate ?? 'HEAD'}`);
}
