import { lstatSync, mkdirSync } from 'node:fs';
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
export async function inspectRepairSource(dir: string, runId?: string): Promise<RepairSource> {
  const key = projectKey(dir);
  const [root, base, ref, clean] = await Promise.all([
    G.atRepoRoot(dir),
    G.headSha(dir),
    G.branchRef(dir),
    G.isClean(dir),
  ]);
  if (!root || !base || !objectId.test(base) || !ref.startsWith('refs/heads/') || !clean)
    throw Error('桌面修复需要已提交且干净的 Git 项目和当前分支，请先核对本地改动。');
  let head = base;
  let candidateKey: string | undefined;
  if (runId !== undefined) {
    const record = reviewRecord(runId);
    const { run, d, range } = record;
    if (
      record.cwd !== dir ||
      record.identity !== key ||
      run.mode !== 'worktree' ||
      run.ref !== ref ||
      range.base !== base ||
      d.published ||
      d.outcome !== 'pending' ||
      d.error ||
      !['unverified', 'passed'].includes(d.verification.status) ||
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
  const { dir, runId, agent, conversationId, signal, work } = options;
  const { key, base, ref, head: from, runId: previous, candidateKey } = options.source;
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(runId) || runId === previous) throw Error('修复运行编号无效。');
  const validate = async () => {
    signal.throwIfAborted();
    const source = await inspectRepairSource(dir, previous);
    if (source.key !== key || source.base !== base || source.head !== from || source.ref !== ref) throw changed();
    if (source.candidateKey !== candidateKey) throw changed();
    signal.throwIfAborted();
    return source;
  };
  const desktopRepairSource = await validate();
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
    id: 'repair',
    type: 'general',
    agent,
    dependsOn: [],
    title: '修复桌面验收失败项',
    instructions: '根据已确认的失败项修改隔离副本，保留原版和验收要求。',
    acceptance: '用原步骤和预期结果重新验收。',
  };
  const plan: Plan = {
    goal: task.title,
    summary: previous ? '基于待审阅版本 ' + previous + ' 修复' : '基于当前项目修复',
    tasks: [task],
  };
  atomicJson(join(logDir, 'plan.json'), { cwd: dir, projectKey: key, conversationId, plan, desktopRepairSource });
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
  const assignment = { task, agent, assignReason: '桌面修复确认成员' };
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
    await work(target);
    await validate();
    // A native worker can commit. Accept only descendants of the exact checked
    // version on this run's branch, even if there are further uncommitted edits.
    const staged = await G.headSha(target);
    if (!staged || !(await G.isAncestor(dir, from, staged))) throw changed();
    await checkTree(staged);
    signal.throwIfAborted();
    await G.commitAll(target, 'agent-hub: desktop repair ' + runId);
    const head = await G.headSha(target);
    if (!head || !(await G.isAncestor(dir, staged, head))) throw changed();
    const files = await G.changedFiles(dir, from, head);
    const all = from === base ? files : await G.changedFiles(dir, base, head);
    if (!files.length || !all.length) throw Error('修复没有产生可供审阅的新改动。');

    // Show the repair-only patch under its task. The main review and undo
    // must cover the full change from the real project, including older work.
    const stats = await G.diffStats(target, base);
    await checkTree(head);
    assertProject(logDir, logKey);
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
        mergedRange: { base: from, head },
        text: '已生成独立修复候选，等待复验和人工审阅。',
      },
    ];
    result.delivery = {
      outcome: 'pending',
      published: false,
      candidateDir: target,
      candidate: branch,
      comparison: { mode: 'worktree', base, head },
      verification: { ...emptyReport(), ...stats, files: all },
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
    const message = signal.aborted ? '已取消桌面修复。' : '桌面修复未完成，请核对原版后重新发起。';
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
