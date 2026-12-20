import { createInterface, type Interface } from 'node:readline/promises';
import pc from 'picocolors';
import { availableAgents, discoverChecks, failedRetry, pickMode, type Hub, type Plan } from '../core/index.js';
import * as ui from './ui.js';

export interface SessionOptions {
  files?: import('../core/mediaTypes.js').Upload[];
  verbose: boolean;
  /** Execute plans without asking. */
  yes: boolean;
  inPlace?: boolean;
  review?: boolean;
  adaptive?: boolean;
}

/** Runs one plan with Ctrl+C cancelling the run (not the whole program). */
export async function executeWithUi(hub: Hub, plan: Plan, opts: SessionOptions, retryRunId?: string) {
  const ac = new AbortController();
  const onSigint = () => {
    if (ac.signal.aborted) process.exit(130);
    ui.warn('正在停止所有 agent…（再按一次 Ctrl+C 强制退出）');
    ac.abort();
  };
  process.on('SIGINT', onSigint);
  try {
    const { run, review, reviewer } = await hub.execute(plan, {
      isolation: opts.inPlace && !retryRunId ? 'auto' : 'worktree',
      retryRunId,
      onEvent: ui.eventPrinter(opts.verbose),
      signal: ac.signal,
      review: opts.review,
      adaptive: opts.adaptive,
    });
    ui.printRunSummary(run);
    if (!run.ok && failedRetry(run.runId, hub.cwd)) ui.info(`在此项目目录重跑未完成任务：agent-hub retry ${run.runId}`);
    if (review) {
      console.log(pc.bold(`\n${pc.yellow('[' + (reviewer ?? hub.config.reviewer) + ']')} 审查总结：`));
      console.log(review);
    }
    return run;
  } finally {
    process.off('SIGINT', onSigint);
  }
}

function explainAdaptive(hub: Hub, plan: Plan, opts: SessionOptions) {
  if ((opts.adaptive ?? hub.config.adaptivePlanning.enabled) && plan.tasks.some(t => t.dependsOn.length)) {
    ui.info(`动态计划调整已开启。Lead 最多额外复核 ${hub.config.adaptivePlanning.maxReviews} 次，可为待执行任务补充说明和前置依赖。`);
  }
}

async function confirmPlan(rl: Interface, hub: Hub, plan: Plan, opts: SessionOptions): Promise<'run' | 'in-place' | 'cancel' | { feedback: string }> {
  const mode = await pickMode(hub.cwd, 'auto', ui.warn);
  await ui.printPlan(plan, hub.config, availableAgents(hub.statuses), hub.cwd, mode);
  if (mode === 'in-place') ui.warn('将直接写入原目录，失败不会自动回退。可取消并先提交已有改动。');
  if (mode === 'worktree') explainAdaptive(hub, plan, opts);
  if (mode === 'worktree' && hub.config.maxTaskRetries) ui.info(`网络或服务故障时每项任务最多自动重试 ${hub.config.maxTaskRetries} 次，可能额外消耗额度。`);
  const settings = hub.config.verification;
  if (settings.enabled) {
    ui.info(`将在本机运行项目验收命令（包含新生成的脚本），仅适用于可信项目。自动修复上限 ${mode==='in-place'?0:settings.maxRepairRounds} 轮。`);
    for (const command of discoverChecks(hub.cwd, settings)) ui.info('  · ' + command.name);
  }
  const answer = (await rl.question(pc.bold('执行这个计划吗？[y 执行 / n 取消 / 或直接输入修改意见] '))).trim();
  if (/^(y|yes|是|好|执行|ok)$/i.test(answer)) return mode === 'worktree' ? 'run' : 'in-place';
  if (!answer || /^(n|no|否|取消)$/i.test(answer)) return 'cancel';
  return { feedback: answer };
}

export async function retryFailedTasks(hub: Hub, runId: string, opts: SessionOptions) {
  const retry = failedRetry(runId, hub.cwd);
  if (!retry) throw new Error('没有可重跑的失败任务，请核对运行编号、项目目录和交付记录。');
  await pickMode(hub.cwd, 'worktree', ui.warn);
  ui.info(`新建隔离副本，保留 ${runId} 的失败现场。按当前配置重新分配下面的任务，已交付的任务不会重跑。`);
  await ui.printPlan(retry.plan, hub.config, availableAgents(hub.statuses), hub.cwd, 'worktree');
  if (!opts.yes) {
    explainAdaptive(hub, retry.plan, opts);
    if (hub.config.verification.enabled) {
      ui.warn('会在本机运行项目检查，包含新生成的脚本。请只对可信项目执行。');
      for (const command of discoverChecks(hub.cwd, hub.config.verification)) ui.info('  · ' + command.name);
    }
    ui.info(`网络或服务故障时每项任务最多自动重试 ${hub.config.maxTaskRetries} 次。`);
    const rl = createInterface({input: process.stdin, output: process.stdout});
    try {
      const answer = await rl.question('确认重跑以上任务吗？[y/N] ');
      if (!/^(y|yes|是|好|执行)$/i.test(answer.trim())) return;
    } finally {
      rl.close();
    }
  }
  if (!(await executeWithUi(hub, retry.plan, opts, runId)).ok) process.exitCode = 1;
}

async function think(hub: Hub, message: string, files?: SessionOptions['files']) {
  process.stdout.write(pc.dim('Lead 思考中…'));
  try {
    return await hub.chat(message, undefined, files);
  } finally {
    process.stdout.write('\r\x1b[K');
  }
}

/** Show the lead's reply; if it carries a plan, confirm and run it (looping on feedback). */
async function handleTurn(rl: Interface, hub: Hub, message: string, opts: SessionOptions): Promise<void> {
  let next: string | undefined = message;
  let fixAttempts = 0;
  const files = opts.files;
  opts.files = undefined;
  while (next !== undefined) {
    const turn = await think(hub, next, fixAttempts === 0 && next === message ? files : undefined);
    next = undefined;
    console.log(`${pc.yellow('[' + turn.agent + ']')} ${turn.reply}`);
    if (turn.planErrors.length) {
      if (++fixAttempts > 2) {
        ui.error(`计划仍然无效：${turn.planErrors.join('；')}。换个说法再试试。`);
        return;
      }
      ui.warn(`Lead 给出的计划有问题，已退回让它修改：${turn.planErrors.join('；')}`);
      next = `你的计划有问题，请修正后重新给出：${turn.planErrors.join('；')}`;
      continue;
    }
    if (!turn.plan) return;
    const decision = opts.yes ? 'run' : await confirmPlan(rl, hub, turn.plan, opts);
    if (decision === 'cancel') {
      ui.info('已取消。可以继续聊，或者说说想怎么改。');
      return;
    }
    if (decision === 'run' || decision === 'in-place') {
      if (opts.yes) await ui.printPlan(turn.plan, hub.config, availableAgents(hub.statuses), hub.cwd);
      await executeWithUi(hub, turn.plan, { ...opts, inPlace: opts.inPlace || decision === 'in-place' });
      return;
    }
    next = `请根据我的意见修改计划：${decision.feedback}`;
  }
}

export async function chatLoop(hub: Hub, opts: SessionOptions, firstMessage?: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(pc.bold('Agent Hub') + pc.dim(`  ·  ${hub.cwd}`));
  ui.info('直接说你想做什么。命令：/status 查看 agent  /cost 本次花费  /exit 退出');
  console.log();
  try {
    if (firstMessage) await safeTurn(rl, hub, firstMessage, opts);
    for (;;) {
      let line: string;
      try {
        line = (await rl.question(pc.bold('你 › '))).trim();
      } catch {
        break; // stdin closed / Ctrl+D
      }
      if (!line) continue;
      if (line === '/exit' || line === '/quit') break;
      if (line === '/status') {
        hub.statuses.filter(s => hub.config.enabledAgents.includes(s.id)).forEach((s) => console.log(`${ui.tag(s.id)} ${s.installed ? (s.auth === 'missing' ? '未登录' : '可用') : '未安装'}`));
        continue;
      }
      if (line === '/cost') {
        ui.info(`Lead 对话累计约 $${hub.lead.totalCostUsd.toFixed(4)}（Claude 的估算，不含其它 agent）`);
        continue;
      }
      await safeTurn(rl, hub, line, opts);
    }
  } finally {
    rl.close();
  }
}

async function safeTurn(rl: Interface, hub: Hub, message: string, opts: SessionOptions) {
  try {
    await handleTurn(rl, hub, message, opts);
  } catch (e) {
    ui.error((e as Error).message);
  }
}

/** One-shot: plan the goal, confirm, run, exit. */
export async function runOnce(hub: Hub, goal: string, opts: SessionOptions & { planOnly?: boolean }) {
  const prompt = `${goal}\n\n（这是一次性任务：请直接给出计划，不要反问；信息不足的地方按最合理的方式假设，并在 reply 里说明。）`;
  const turn = await think(hub, prompt, opts.files);
  console.log(`${pc.yellow('[' + turn.agent + ']')} ${turn.reply}`);
  if (!turn.plan) {
    ui.error(turn.planErrors.length ? `计划无效：${turn.planErrors.join('；')}` : '没有可执行的任务计划。');
    process.exitCode = 1;
    return;
  }
  if (opts.planOnly) {
    await ui.printPlan(turn.plan, hub.config, availableAgents(hub.statuses), hub.cwd);
    return;
  }
  if (opts.yes) {
    await ui.printPlan(turn.plan, hub.config, availableAgents(hub.statuses), hub.cwd);
    if (!(await executeWithUi(hub, turn.plan, opts)).ok) process.exitCode = 1;
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const decision = await confirmPlan(rl, hub, turn.plan, opts);
    if (decision === 'in-place') opts.inPlace = true;
    if (decision !== 'run' && decision !== 'in-place') {
      ui.info('已取消。想边聊边改计划，用 agent-hub chat。');
      return;
    }
  } finally {
    rl.close();
  }
  if (!(await executeWithUi(hub, turn.plan, opts)).ok) process.exitCode = 1;
}
