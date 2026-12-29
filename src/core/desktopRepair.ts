import { rememberCandidateState } from './candidateState.js';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { atomicJson, hubHome } from './configFiles.js';
import { emptyReport } from './delivery.js';
import type { RunResult } from './executor.js';
import * as G from './git.js';
import { assertProject, projectKey } from './projectIdentity.js';
import { checkedTaskTree } from './recovery.js';
import { checkCandidate, objectId, reviewRecord, workRoot } from './review.js';
import { hasReviewIntent } from './reviewIntent.js';
import type { AgentId, Plan, PlannedTask } from './types.js';
import { canonicalPath } from './windowsPaths.js';

export interface RepairSource {
  key: string;
  base: string; // the current project's commit, also the rollback target
  head: string; // the exact revision checked by the user
  ref: string;
  runId?: string;
  candidateKey?: string;
}

const changed = () => new Error('项目、分支或候选版本已改变，请重新打开对应版本并验收。');

/** A report's version is pinned before the first approval, never inferred from the latest run. */
export async function inspectRepairSource(dir: string, runId?: string, workSessionId?: string): Promise<RepairSource> {
  const key = projectKey(dir);
  const [revision, clean] = await Promise.all([G.rootRevision(dir), G.isClean(dir)]);
  if (!revision || !objectId.test(revision.head) || !clean)
    throw Error(workSessionId
      ? '工作会话需要在 Git 项目根目录打开已提交的分支。请先保存并提交本地改动。'
      : '桌面修复需要已提交且干净的 Git 项目和当前分支，请先核对本地改动。');
  const {head: base, ref} = revision;
  let head = base;
  let candidateKey: string | undefined;
  if (runId !== undefined) {
    const record = reviewRecord(runId);
    const { run, d, range } = record;
    // Failed checks block acceptance, but the same work session can fix its own candidate.
    if (workSessionId && JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8')).workSessionId !== workSessionId)
      throw changed();
    if (
      record.cwd !== dir ||
      record.identity !== key ||
      run.mode !== 'worktree' ||
      run.ref !== ref ||
      range.base !== base ||
      d.published ||
      d.outcome !== 'pending' ||
      d.error ||
      !['unverified', 'passed', ...(workSessionId ? ['failed'] : [])].includes(d.verification.status) ||
      hasReviewIntent(run.logDir)
    )
      throw Error('请先核对原项目和待审阅的 Git 候选版本。快照和已处理的版本不能直接修复。');
    candidateKey = projectKey(record.target);
    await checkCandidate(record);
    if (!(await G.hasBranchAt(dir, record.branch, range.head))) throw changed();
    assertProject(record.target, candidateKey);
    head = range.head;
  }
  assertProject(dir, key);
  return { key, base, head, ref, ...(runId === undefined ? {} : { runId, candidateKey }) };
}

interface RepairOptions {
  dir: string;
  source: RepairSource;
  agent: AgentId;
  conversationId: string;
  signal: AbortSignal;
  runId: string;
  work: (cwd: string) => Promise<void>;
  session?: {
    id: string;
    title: string;
    sourceOwner?: string;
    // Only a fresh, complete local verification can re-submit the identical commit.
    revalidateOf?: string;
    inputs?: import('./workSessions/combination.js').CombinationInput[];
    checkout: () => { runId: string; key: string } | undefined;
    verify: (target: string, head: string, files: string[]) => Promise<Pick<import('./verification.js').Verification,'checks'|'status'>>;
  };
}

// Only claim fresh run directories. Never reuse a partially written run or follow
// a redirected runs/worktrees directory into a project or another checkout.
function reserve(path: string) {
  const home = hubHome();
  let parent = home;
  for (const part of relative(home, dirname(path)).split(sep)) {
    parent = join(parent, part);
    if (!lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent, { mode: 0o700 });
    if (!lstatSync(parent).isDirectory()) throw Error('修复记录目录已改变。');
  }
  mkdirSync(path, { mode: 0o700 });
}

/** Make one pending, reviewable delivery in a separate checkout. No checkout,
 * reset or merge is performed in either the project or the previous candidate. */
export async function makeRepairCandidate(options: RepairOptions) {
  const { dir, runId, agent, conversationId, signal, work, session } = options;
  const { key, base, ref, head: from, runId: previous, candidateKey } = options.source;
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(runId) || runId === previous) throw Error('修复运行编号无效。');
  const validate = async () => {
    signal.throwIfAborted();
    const source = await inspectRepairSource(dir, previous, session?.sourceOwner ?? session?.id);
    if (source.key !== key || source.base !== base || source.head !== from || source.ref !== ref) throw changed();
    if (source.candidateKey !== candidateKey) throw changed();
    signal.throwIfAborted();
    return source;
  };
  const desktopRepairSource = await validate();
  const revalidating = session?.revalidateOf !== undefined;
  if (revalidating && (!previous || session.revalidateOf !== previous || session.sourceOwner ||
      session.inputs || from === base || reviewRecord(previous).d.verification.status !== 'failed')) throw changed();
  const reviewRoot = canonicalPath(dir);
  const home = hubHome();
  const insideProject = (folder: string) => folder === reviewRoot || folder.startsWith(reviewRoot + sep);
  if (insideProject(resolve(home))) throw Error('请将 Agent Hub 数据目录放到项目外。');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (insideProject(canonicalPath(home))) throw Error('请将 Agent Hub 数据目录放到项目外。');
  const logDir = join(home, 'runs', runId);
  const root = workRoot(dir, runId);
  const target = join(root, '_delivery');
  const branch = 'agent-hub/' + runId + '/_delivery';
  reserve(logDir);
  reserve(root);
  const logKey = projectKey(logDir);
  const rootKey = projectKey(root);
  const started = Date.now();
  const task: PlannedTask = {
    id: session ? 'work' : 'repair',
    type: 'general',
    agent,
    dependsOn: [],
    title: session?.title ?? '修复桌面验收失败项',
    instructions: revalidating ? '按原检查计划重新验收同一版本，未调用成员。' :
      session ? '按确认的工作要求修改隔离副本。' : '根据已确认的失败项修改隔离副本，保留原版和验收要求。',
    acceptance: session ? '检查本轮改动并交由用户审阅。' : '用原步骤和预期结果重新验收。',
  };
  const plan: Plan = {
    goal: task.title,
    summary: session?.inputs ? '组合两份成员候选并独立检查' : session ? '单成员工作 · '+(previous ?? '当前项目') : previous ? '基于待审阅版本 ' + previous + ' 修复' : '基于当前项目修复',
    tasks: session?.inputs ? session.inputs.map((input,index) => ({
      ...task, id: 'member-' + (index+1), title: input.title,
      agent: reviewRecord(input.runId).run.results[0].agent,
      instructions: '组合已确认的成员候选 ' + input.runId,
    })) : [task],
  };
  atomicJson(join(logDir, 'plan.json'), { cwd: dir, projectKey: key, conversationId, plan, desktopRepairSource, workSessionId:session?.id });
  const result: RunResult = {
    runId,
    mode: 'worktree',
    logDir,
    startSha: base,
    ref,
    reviewRoot,
    ok: false,
    results: [],
  };
  const assignment = { task, agent, assignReason: session ? '用户指定成员' : '桌面修复确认成员' };
  function save() {
    assertProject(logDir, logKey);
    const file = join(logDir, 'result.json');
    if (lstatSync(file, { throwIfNoEntry: false })) throw changed();
    result.durationMs = Date.now() - started;
    atomicJson(file, result);
  }
  let targetKey: string | undefined;
  async function checkTree(head: string) {
    if (!targetKey) throw changed();
    assertProject(dir, key);
    assertProject(root, rootKey);
    assertProject(target, targetKey);
    await checkedTaskTree(dir, '_delivery', runId, head, dir);
    assertProject(target, targetKey);
  }

  try {
    await G.addWorktree(dir, target, branch, from);
    targetKey = projectKey(target);
    await checkTree(from);
    if (!(await G.isClean(target))) throw changed();
    await validate();
    assertProject(target, targetKey);
    if (!revalidating) await work(target);
    await validate();
    // A native worker can commit. Accept only descendants of the exact checked
    // version on this run's branch, even if there are further uncommitted edits.
    const staged = await G.headSha(target);
    if (!staged || !(await G.isAncestor(dir, from, staged))) throw changed();
    await checkTree(staged);
    signal.throwIfAborted();
    if (!revalidating) await G.commitAll(target, (session ? 'agent-hub: member work ' : 'agent-hub: desktop repair ') + runId);
    const head = await G.headSha(target);
    if (!head || !(await G.isAncestor(dir, staged, head))) throw changed();
    if (revalidating && head !== from) throw changed();
    const taskBase = revalidating ? base : from;
    const files = await G.changedFiles(dir, taskBase, head);
    const all = taskBase === base ? files : await G.changedFiles(dir, base, head);
    if (!files.length || !all.length) throw Error(session ? '未产生可供审阅的新改动。' : '修复没有产生可供审阅的新改动。');

    // Show the repair-only patch under its task. The main review and undo
    // must cover the full change from the real project, including older work.
    const stats = await G.diffStats(target, base);
    if (session) {
      assertProject(logDir, logKey);
      atomicJson(join(logDir, 'plan.json'), {
        cwd: dir, projectKey: key, conversationId, plan, desktopRepairSource,
        workSourceOwner: session.sourceOwner, workInputs: session.inputs,
        workSessionId: session.id, workCandidateKey: targetKey, workCheckout: session.checkout(),
      });
    }
    const evidence = await session?.verify(target, head, all);
    if (revalidating) {
      const initial = reviewRecord(previous!).d.verification;
      if (!evidence || evidence.status !== 'passed' || initial.status !== 'failed' ||
          !initial.checks.length || new Set(initial.checks.map(c => c.name)).size !== initial.checks.length ||
          evidence.checks.length !== initial.checks.length ||
          evidence.checks.some((c, index) => c.state !== 'passed' || c.name !== initial.checks[index].name))
        throw changed();
    }
    signal.throwIfAborted();
    await checkTree(head);
    assertProject(logDir, logKey);
    await rememberCandidateState(target, logDir, head, all);
    await G.rememberCandidateIgnored(target, logDir, head);
    if (!(await G.isClean(target))) throw changed();
    await validate();
    assertProject(target, targetKey);
    result.results = [
      {
        ...assignment,
        status: 'done',
        ok: true,
        durationMs: Date.now() - started,
        filesChanged: files,
        mergedRange: { base: taskBase, head },
        text: revalidating ? '同一版本已按原检查计划重新验收，等待人工审阅。' :
          session ? '已生成独立工作候选，请核对检查结果和改动。' : '已生成独立修复候选，等待复验和人工审阅。',
      },
    ];
    if (session?.inputs) {
      result.results = await Promise.all(session.inputs.map(async (input, index) => {
        const part = reviewRecord(input.runId).run.results[0];
        return {
          ...result.results[0],
          agent: part.agent,
          task: plan.tasks[index],
          assignReason: '组合所选候选', text: '贡献来自 ' + input.runId,
          filesChanged: await G.changedFiles(dir, base, input.head),
          mergedRange: {base, head:input.head},
        };
      }));
    }
    result.delivery = {
      outcome: 'pending',
      published: false,
      candidateDir: target,
      candidate: branch,
      comparison: { mode: 'worktree', base, head },
      verification: { ...emptyReport(), ...stats, ...evidence, files: all },
    };
    save();
    return { runId, head, files };
  } catch (error) {
    // Only an untouched checkout that we created can be removed on failure.
    // In particular, git worktree remove would silently drop ignored files.
    let kept = !!targetKey;
    if (targetKey) {
      try {
        await checkTree(from);
        if (await G.isClean(target)) {
          await G.checkCandidateCleanup(target, logDir, from);
          assertProject(target, targetKey);
          assertProject(dir, key);
          await G.removeCandidate(dir, target, branch, from);
          kept = false;
        }
      } catch {
        /* Preserve changed or unrecognised copies. */
      }
    }
    const status = signal.aborted ? 'cancelled' : 'failed';
    const message = session ? (signal.aborted ? '已停止成员工作。' : '成员工作未完成，原有候选未被覆盖。') : signal.aborted ? '已取消桌面修复。' : '桌面修复未完成，请核对原版后重新发起。';
    result.results = [
      {
        ...assignment,
        status,
        ok: false,
        durationMs: Date.now() - started,
        filesChanged: [],
        text: '',
        error: message,
        ...(kept ? { keptBranch: branch, keptWorktree: target } : {}),
      },
    ];
    result.delivery = { outcome: status, published: false, error: message, verification: emptyReport() };
    save();
    throw error;
  }
}
