import { tr } from '../../src/i18n/index.js';
import { checkContinuation, rememberNativeTurn, type AutonomyBinding } from './autonomy/turn.js';
import { requireFailedChecks } from './autonomy/checks.js';
import { noChange } from './autonomy/failure.js';
import { checkPlanKey } from './recheck.js';
import { trackCodex, type CodexMeter } from '../../../src/core/workSessions/native/codexUsage.js';
import { workPrompt, handoffText, followUpTag, workReply, type Handoff } from './workPrompt.js';
import { withHubCapacity } from '../../../src/core/workSessions/native/scheduler.js';
import { resourceOnly } from '../../../src/core/references/capabilities.js';
import { inMediaFolder } from '../../../src/core/attachments.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { AgentAdapter } from '../../../src/core/adapters/base.js';
import { requestedHelp } from '../../../src/core/assistance.js';
import { inspectRepairSource, makeRepairCandidate, type RepairSource } from '../../../src/core/desktopRepair.js';
import * as G from '../../../src/core/git.js';
import { withWorkerCapacity } from '../../../src/core/consultationSlots.js';
import { workProgress } from './progress.js';
import { runWorker, type WorkerPolicy } from '../../../src/core/permissions.js';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import { checkedTaskTree } from '../../../src/core/recovery.js';
import { agentMeta, canHostHub, providerId } from '../../../src/core/registry.js';
import { workRoot } from '../../../src/core/review.js';
import { checkBudget, withTurnLimit } from '../../../src/core/usageStore.js';
import { checkStatus, discoverChecks, verify } from '../../../src/core/verification.js';
import { validationPlan } from '../../../src/core/validation915/plan.js';
import { continuationAdvice } from './continuationAdvice.js';
import { openPageTool, supportsPageTool } from '../../../src/core/validation916/mcp.js';
import { canOfferPageTool } from '../../../src/core/validationPolicy.js';
import { createPageSession } from './pageTool.js';
import { plannedValidation } from '../../../src/core/validationAdvice.js';
import { approvedCopy, checkAssets } from './assetChecks.js';
import {
  nativeCapabilities,
  runNativeTurn,
  withNativeSlot,
  supportsNativeSteer,
} from '../../../src/core/workSessions/native/index.js';
import type { WorkMember, WorkRound } from '../../src/shared/workSessions.js';
import { recipients, type Recipient } from '../desktopChecks/repairWorker.js';
import { redact, redactText } from '../runtime/process.js';
import type { ProjectSessions } from '../sessions.js';
import { guidanceBridge, type Guide } from './guidance.js';
import type { Binding } from './coordination.js';
import type { StoredWork } from './store.js';

export type WorkTarget = { member: WorkMember; recipient: Recipient; version?: string };
export function targets(sessions: ProjectSessions, dir: string, cid: string): WorkTarget[] {
  const { hub } = sessions.repairContext(dir, cid);
  return recipients(sessions, dir, cid).map((recipient) => {
    const { id, label, identity, mode } = recipient;
    const version = (hub.statuses.find((s) => s.id === id) ?? hub.statuses.find((s) => s.id === providerId(id)))
      ?.version;
    const tools = canHostHub(id);
    const cap = tools ? undefined : nativeCapabilities(id, version);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([projectKey(dir), id, identity, mode, version]))
      .digest('hex');
    return {
      recipient,
      version,
      member: {
        id,
        images: !tools && agentMeta(id).supportsImages,
        label: label.replace(/ · (Hub 工具|原生 Agent)$/, ''),
        blocked: cap?.resume === 'history' ? cap.note : undefined,
        engine: tools ? 'hub' : 'native',
        fingerprint,
        resume: cap?.resume ?? 'history',
        liveInput: !tools && supportsNativeSteer(id, version),
        note:
          !tools && supportsNativeSteer(id, version) ? '可按原生 ID 续接。开始前可选择启用本轮实时补充。' : cap?.note,
      },
    };
  });
}

const stale = () => Error('项目、工作目录、模型或授权已改变，请核对现有工作后再操作。');
type Input = {
  sessions: ProjectSessions;
  dir: string;
  cid: string;
  item: StoredWork;
  grouped?: 'A' | 'B';
  binding?: Omit<Binding, 'autonomy'> & { autonomy?: AutonomyBinding };
  files?: import('../../../src/core/mediaTypes.js').Upload[];
  evidence?: { runId: string; head: string; bytes: Uint8Array };
  inherited?: Handoff;
  validateGroup: (source: RepairSource) => void;
  bindNative: (id: string) => void;
  round: WorkRound;
  target: WorkTarget;
  signal: AbortSignal;
  save: () => void;
  notify: () => void;
  setGuide: (guide?: Guide) => void;
  confirm: (details: string, signal?: AbortSignal) => Promise<boolean>;
};

function compare(source: RepairSource, item: StoredWork) {
  const prior = item.session.rounds.find((r) => r.id === source.runId);
  if (
    source.key !== item.projectKey ||
    (source.runId && (!prior || source.head !== prior.head || source.candidateKey !== item.candidateKey)) ||
    (item.base && (item.base !== source.base || item.ref !== source.ref))
  )
    throw stale();
}

// The writable checkout has a stable location for native CLIs. Each reviewed
// version lives on its own immutable branch, never the live working directory.
export async function perform(input: Input) {
  const progress = workProgress(input.round, input.signal, input.notify);
  try {
    await performRound(input, progress);
  } finally {
    progress.dispose();
  }
}

async function performRound(input: Input, progress: ReturnType<typeof workProgress>) {
  const { sessions, dir, cid, item, round, target, signal, save, notify, confirm } = input;
  const resources = input.files?.filter(f => resourceOnly(target.member.id, f.name)) ?? [];
  if (resources.length && target.member.engine !== 'native') throw stale();
  if (resources.length && input.binding) {
    const file=input.binding.primaryImage;
    if (!file || !approvedCopy(input.binding,target.member.id,resources) ||
      !Buffer.from(await file.bytes()).equals(resources[0].bytes)) throw stale();
    signal.throwIfAborted();
  }
  const { session } = item;
  const { hub, mode, approve, ask } = sessions.repairContext(dir, cid);
  const { member, recipient, version } = target;
  const validation = validationPlan(round.prompt, hub.config.verification, {
    page: !!input.binding?.batchPage,
    extended: input.binding?.extendedPage,
  });
  round.validation = validation.summary;
  const seed = input.inherited;
  const pin = input.binding?.autonomy && { ...input.binding.autonomy };
  const continuing = pin?.kind === 'continue';
  const continuation = checkContinuation(
    pin, !!input.binding?.requireNativeResume, item, round, seed, input.binding?.grantId,
  );
  if (
    continuing &&
    (input.grouped || member.engine !== 'native' || member.resume !== 'native' ||
      member.id !== session.member.id || member.fingerprint !== session.member.fingerprint ||
      item.checkout?.mode !== mode)
  )
    throw stale();
  const fork = session.forkedFrom;
  if (fork && !session.candidateId &&
    (!seed || fork.sessionId !== seed.owner || fork.candidateId !== seed.runId || fork.head !== seed.head))
    throw stale();
  if (seed && (seed.owner === session.id || session.candidateId || item.checkout?.nativeId)) throw stale();
  const owner = seed?.owner ?? session.id;
  const source = await inspectRepairSource(dir, seed?.runId ?? session.candidateId, owner);
  function checkSource(current: RepairSource) {
    continuation.checkSource(current);
    if (seed) {
      if (
        current.key !== item.projectKey ||
        current.head !== seed.head ||
        current.runId !== seed.runId ||
        current.candidateKey !== source.candidateKey ||
        current.ref !== source.ref ||
        current.base !== source.base
      )
        throw stale();
    } else compare(current, item);
    input.validateGroup(current);
  }
  checkSource(source);
  round.from = source.head;
  const checkMember = () => {
    signal.throwIfAborted();
    assertProject(dir, item.projectKey);
    const now = targets(sessions, dir, cid).find((t) => t.member.id === member.id);
    if (!now || now.member.fingerprint !== session.member.fingerprint || now.recipient.adapter !== recipient.adapter)
      throw stale();
  };
  const validate = async () => {
    const current = await inspectRepairSource(dir, source.runId, owner);
    checkSource(current);
    if (current.base !== source.base || current.ref !== source.ref) throw stale();
    // For a fresh task inspectRepairSource just verified the original branch,
    // HEAD and clean state. Recheck after any asynchronous candidate inspection.
    if (source.runId) await G.assertPublishable(dir, source.base, source.ref);
    checkMember();
  };
  const { step, stage } = progress;
  checkMember();
  checkBudget(dir);
  if (
    !input.binding &&
    !(await confirm(
      [
        input.grouped ? input.grouped + ' · ' + member.label + ' · ' + session.title : member.label,
        tr("版本 ") +
          source.head.slice(0, 10) +
          (seed
            ? tr(" · 来自候选 ") + seed.runId + tr("，新会话独立执行，保留原会话及候选")
            : source.runId
              ? tr(" · 基于上次候选")
              : tr(" · 当前项目")),
        tr("在独立 Git 工作目录修改，完成后由你审阅。工作目录可以持续保留。仅对可信项目授权，运行代码可能访问本机文件和网络。"),
        mode === 'full' ? tr("完全访问已开启，成员也可以操作工作目录以外的文件。") : tr("沿用当前项目权限。"),
        ...(seed ? [handoffText(seed, round.prompt.slice(0, 1200))] : []),
        item.checkout?.nativeId
          ? tr("将按原生 ID 继续。应用无法确认外部 CLI 是否已切换登录账号，换号后请取消并新建工作会话。")
          : source.runId
            ? tr("基于候选文件和近期摘要开始，不会自动重发旧任务。")
            : tr("仅调用所选成员。"),
        ...(input.files?.length
          ? [tr('本轮将向该成员提供下列原件，可能上传至对应服务。') + '\n' + input.files.map(f => f.name).join(' · ')]
          : []),
        ...(resources.length
          ? [tr("仅作资源文件，可复制到开发副本，不按多模态输入解析。") + '\n' + resources.map(f => f.name).join(' · ')]
          : []),
        ...(input.evidence
          ? [tr("包含一张候选版本 ") + input.evidence.head.slice(0, 10) + tr(" 的截图，仅作为本轮参考，可能传到所选厂商。")]
          : []),
        ...(round.liveInput ? [tr("已启用原生实时补充。每次追加都需单独确认，可能产生额外调用。")] : []),
        round.prompt.slice(0, 1200),
      ].join('\n\n'),
    ))
  )
    throw new Error('已取消本次工作，未调用成员。');
  await input.binding?.validate();
  await validate();
  checkBudget(dir);
  round.approvedAt = Date.now();
  item.base = source.base;
  item.ref = source.ref;
  round.phase = 'running';
  step('准备独立工作目录');
  save();
  const policy: WorkerPolicy = {
    mode: 'ask',
    approve: async (request, abort) => {
      progress.resetValidation();
      round.awaitingApproval = true;
      if (request.kind === 'worker') stage('preparing', '等待你批准本次执行');
      else notify();
      try {
        const yes = await approve?.(request, abort);
        if (yes) await validate();
        return !!yes;
      } finally {
        delete round.awaitingApproval;
        if (!signal.aborted) notify();
      }
    },
  };
  let nextId: string | undefined;
  let nextUsage: CodexMeter['total'];
  let commitAdvice: ReturnType<typeof continuationAdvice>['commit'] | undefined;
  let dispatched = false;
  const delivery = await makeRepairCandidate({
    dir,
    runId: round.id,
    agent: member.id,
    conversationId: cid,
    signal,
    source,
    session: {
      id: session.id,
      sourceOwner: seed?.owner,
      title: session.title,
      checkout: () => item.checkout && { runId: item.checkout.runId, key: item.checkout.key },
      verify: async (targetDir, head, files) => {
        progress.clear();
        round.phase = 'checking';
        step('核对改动与检查结果');
        save();
        const settings = hub.config.verification;
        const commands = discoverChecks(targetDir, settings);
        round.checkPlan = checkPlanKey(head, files, commands, settings.timeoutSeconds);
        const checks = await verify({
          fileChecks: input.binding?.fileChecks,
          candidateHead: head,
          batchChecks: mode !== 'ask',
          dir: targetDir,
          original: dir,
          commands,
          settings,
          signal,
          permissions: policy,
          baseline: [],
          files,
          progress: step,
          onProgress: (checkProgress) => {
            round.checkProgress = checkProgress && { ...checkProgress, candidateFiles: files.length };
            if (checkProgress && !signal.aborted && round.phase === 'checking') notify();
          },
          onCheck: (check) => {
            if (!signal.aborted && round.phase === 'checking') {
              round.checks = [...round.checks, check];
              notify();
            }
          },
        });
        delete round.checkProgress;
        signal.throwIfAborted();
        if (input.binding && settings.enabled) {
          await checkAssets(input.binding,targetDir,head,checks,signal,step,settings.browserChecks!==false);
          signal.throwIfAborted();
        }
        if ((await G.headSha(targetDir)) !== head || !(await G.isClean(targetDir))) throw stale();
        if (continuation.previousChecks) requireFailedChecks(continuation.previousChecks, checks);
        round.checks = checks.map((c) => ({ ...c, detail: c.detail && redactText(c.detail).slice(-3000) }));
        validation.summary.local = checks.filter(c=>c.state!=='skipped').length;
        round.verification = checkStatus(checks);
        return { checks: round.checks, status: round.verification };
      },
    },
    work: async (targetDir) => {
      const targetKey = projectKey(targetDir);
      continuation.checkCheckout();
      if (pin && seed && item.checkout) throw stale();
      if (!item.checkout) {
        const path = join(workRoot(dir, round.id), 'work');
        await G.addWorktree(dir, path, 'agent-hub/' + round.id + '/work', source.head);
        item.checkout = { runId: round.id, key: projectKey(path), head: source.head, mode };
        save();
      }
      const checkout = item.checkout;
      if (checkout.head !== source.head || checkout.mode !== mode) throw stale();
      const { dir: cwd } = await checkedTaskTree(dir, 'work', checkout.runId, source.head, dir);
      const guard = () => {
        assertProject(cwd, checkout.key);
        signal.throwIfAborted();
      };
      guard();
      if (!(await G.isClean(cwd))) throw Error('上轮工作目录存在未保存改动，已保留现场。请检查运行记录。');
      continuation.checkCheckout();
      const resumeId = checkout.nativeId;
      const checkStart = async () => {
        const tree = await checkedTaskTree(dir, 'work', checkout.runId, source.head, dir);
        if (tree.dir !== cwd || !(await G.isClean(cwd))) throw stale();
        guard();
        if (item.checkout !== checkout || checkout.head !== source.head || checkout.mode !== mode ||
          checkout.nativeId !== resumeId) throw stale();
      };
      const advice = plannedValidation(member.id,round.prompt,{
        ...validation.advice,
        image: !!input.binding?.primaryImage && input.binding.primaryImage.name === input.files?.[0]?.name && !resumeId,
        repair: pin?.kind === 'repair',
      });
      const hints = continuationAdvice(checkout, member.fingerprint, advice.text,
        member.engine === 'native' && advice.planned && !validation.advice.investigation &&
        !input.evidence && !input.files?.length && !seed && !pin && !round.liveInput, resumeId);
      const { prompt: initialPrompt, tag } = workPrompt(
        round, pin ? [] : session.rounds, resumeId, seed, input.evidence?.head, continuing,
        {
          planned: advice.planned,
          text: hints.text,
        },
      );
      // Keep the task reservation and native identity for a repair. Only its
      // attribution within the request changes.
      if (pin?.kind==='repair') tag.phase='repair';
      const priorUsage = checkout.codexUsage;
      const codex: CodexMeter = { version, thread: resumeId, total: resumeId ? priorUsage : undefined };
      const sharedSlot = {
        projectKey: item.projectKey,
        sessionId: session.id,
        requestId: round.id,
        member: member.id,
        cwd,
        signal,
        concurrency: hub.config.concurrency,
        parallelWorkers: hub.config.parallelWorkers,
        queued: (why: string) => {
          round.phase = 'waiting';
          stage('queued', '等待成员执行');
          step(why);
          save();
        },
      };
      const base = recipient.adapter;
      let interruptedPrompt: string | undefined;
      const adapter: AgentAdapter = {
        id: base.id,
        name: base.name,
        strengths: base.strengths,
        installCommand: base.installCommand,
        detect: (opts) => base.detect(opts),
        loginCommand: () => base.loginCommand(),
        run: async (prompt, options) => {
          const current = interruptedPrompt ? [interruptedPrompt, prompt].join('\n') : prompt;
          interruptedPrompt = undefined;
          const dispatch = async () => {
            if (round.phase === 'waiting') {
              await options.recheckAfterQueue?.();
              guard();
              checkBudget(dir);
              round.phase = 'running';
              stage('preparing', '已取得执行名额，正在调用原成员');
            }
            if (continuing && (!resumeId || options.resumeId !== resumeId || options.cwd !== cwd)) throw stale();
            if (options.resumeId) input.bindNative(options.resumeId);
            markDispatch();
            const invoke = async (images?: string[]) => {
              const bridge = round.liveInput
                ? guidanceBridge({
                    onInstruction:progress.resetValidation,
                    dir,
                    session,
                    round,
                    signal,
                    notify,
                    save,
                    confirm,
                    setGuide: input.setGuide,
                    check: async () => {
                      await validate();
                      guard();
                      const head = await G.headSha(cwd);
                      if (!head || !(await G.isAncestor(dir, source.head, head))) throw stale();
                      await checkedTaskTree(dir, 'work', checkout.runId, head, dir);
                      guard();
                      checkMember();
                    },
                  })
                : undefined;
              const binding = input.binding;
              let tool: Awaited<ReturnType<typeof openPageTool>> | undefined;
              try {
                if (binding?.livePage && binding.batchPage && canOfferPageTool(validation.summary.mode) && validation.ownership && !validation.advice.focused && validation.web &&
                    validation.advice.page && hub.config.verification.livePage === true && member.engine === 'native' &&
                    supportsPageTool(member.id, version, round.liveInput) && options.cwd === cwd) {
                  // One server per actual dispatch. Neither the renderer nor the model
                  // supplies an identity, a command, a URL, an entry point or a path.
                  const page = createPageSession({
                    cwd, cache:binding.fileChecks?.site, check:binding.batchPage, extended:!!validation.summary.extended,
                    repeat:validation.repeatExpected, summary:validation.summary,
                    verify:async () => {
                      guard();
                      if (!dispatched || item.checkout !== checkout || round.phase !== 'running' ||
                          round.ended || round.awaitingApproval || checkout.head !== source.head) throw stale();
                      await binding.validate();
                      await validate();
                      if ((await checkedTaskTree(dir,'work',checkout.runId,source.head,dir)).dir !== cwd) throw stale();
                      checkMember();
                      guard();
                    },
                    report:() => {
                      if (!signal.aborted && !round.ended && round.phase === 'running') notify();
                    },
                  });
                  tool = await openPageTool(cwd,signal,page).catch(() => undefined);
                  guard();
                }
                const usageTag = calls === 1 ? tag : followUpTag(tag, options.resumeId, current.includes(initialPrompt));
                const hint = tool ? '可先用 validate_page 一次抽查静态首页，按实测补缺口。\n' : '';
                const currentOptions = {
                  ...options,
                  ...(images ? { images } : {}),
                  usageTag: hint ? {...usageTag, contextChars: {...usageTag.contextChars,
                    instructions:(usageTag.contextChars?.instructions ?? 0) + hint.length}} : usageTag,
                };
                return await runNativeTurn({
                  onSteer: bridge?.bind,
                  member: member.id,
                  requestId: round.id,
                  adapter: base,
                  options: providerId(member.id) === 'codex' ? trackCodex(tool?.bind(currentOptions) ?? currentOptions, codex) : currentOptions,
                  prompt: hint + current,
                  cliVersion: version,
                });
              } finally {
                progress.clear();
                await tool?.close();
                await bridge?.close();
              }
            };
            return !input.files?.length && input.evidence && calls === 1
              ? inMediaFolder([{ name: 'review.png', bytes: input.evidence.bytes }], (_dir, paths) => invoke(paths))
              : invoke();
          };
          const response = input.grouped
            ? await withNativeSlot(
                {
                  ...sharedSlot,
                  resumeId: options.resumeId,
                  handoff: !!seed && !calls,
                },
                dispatch,
              )
            : await withWorkerCapacity(member.id, signal, () => undefined, sharedSlot.queued, dispatch);
          // A failed protocol handshake never opened a turn. Preserve the
          // original binding only on a proven non-dispatch and unchanged tree.
          if (round.liveInput && !response.ok && response.dispatched === false && calls === 1) {
            guard();
            await checkedTaskTree(dir, 'work', checkout.runId, source.head, dir);
            if (!(await G.isClean(cwd))) throw stale();
            guard();
            checkout.nativeId = resumeId;
            checkout.codexUsage = priorUsage;
            dispatched = false;
            if (!session.draft) session.draft = round.prompt;
            throw Error('实时补充通道未就绪，未派发本轮。请核对客户端，或关闭实时补充后重试。');
          }
          if (response.sessionId) input.bindNative(response.sessionId);
          guard();
          round.continuity =
            !options.resumeId && tag.continuation === 'history' && response.continuity === 'new' ? 'history' : response.continuity;
          if (options.resumeId && response.continuity !== 'verified') {
            // A login failure can precede opening the thread. Keep only the
            // previously verified ID, and require user input and approval again.
            const help = !response.ok && requestedHelp(response);
            if (help && (help.kind === 'login' || help.kind === 'github')) {
              interruptedPrompt = prompt;
              return { ...response, sessionId: options.resumeId };
            }
            throw Error('原生会话未能核对，已停止，没有自动重发。');
          }
          return response;
        },
      };
      let calls = 0;
      const invalidateCheckout = () => {
        // Persist before sending. A later crash must never recover a thread
        // or counter whose last receipt is uncertain.
        checkout.nativeId = undefined;
        checkout.codexUsage = undefined;
        try {
          save();
        } catch (error) {
          checkout.nativeId = resumeId;
          checkout.codexUsage = priorUsage;
          throw error;
        }
        dispatched = true;
        stage('dispatching', member.engine === 'hub'
          ? '正在调用 Hub 执行引擎'
          : resumeId ? '正在准备原生续接' : '正在派发本轮工作');
      };
      const markDispatch = () => {
        round.phase = 'running';
        calls++;
        if (dispatched) stage('dispatching', '正在派发本轮工作');
        else if (input.binding) stage('preparing', '核对委托额度和本次授权');
        else invalidateCheckout();
      };
      try {
        const workerPolicy: WorkerPolicy = {
          mode,
          approve: policy.approve,
          assist:
            member.engine === 'hub'
              ? undefined
              : async (request, stop) => {
                  guard();
                  progress.resetValidation();
                  progress.clear();
                  round.phase = 'waiting';
                  step('等待你在主对话中回应协助请求');
                  save();
                  const reply = await ask(round.id, request, stop);
                  guard();
                  round.phase = 'running';
                  stage('preparing', '已收到答复，正在重新核对工作版本');
                  return reply;
                },
        };
        if (tag.continuation === 'history') round.continuity = 'history';
        const work = () =>
          runWorker(
            workerPolicy,
            adapter,
            {
              title: session.title,
              detail: round.prompt,
              taskId: round.taskId,
              isolatedProject: dir,
              boundSession: member.resume,
              references: input.files && (async () => input.files!),
              allowResources: resources.length > 0,
              // Never conflate a generated asset, original or evidence with a
              // visual reference, or alter positional native --image arguments.
              shareIdenticalPictures: member.engine === 'native' && validation.ownership &&
                (providerId(member.id)==='gemini' || providerId(member.id)==='claude') &&
                !input.binding?.primaryImage && !input.evidence && !resources.length &&
                !/逐[个张一]|分别|按顺序|每[张份]|原件|复制|独立|不同路径|\b(?:copy|separate|each|in order|distinct|originals?)\b/iu.test(round.prompt),
              beforeDispatch: async () => {
                if (
                  calls &&
                  !(await confirm(
                    tr("继续当前工作将再次调用 ") +
                      member.label +
                      tr("。请核对协助答复并确认剩余额度。") +
                      (interruptedPrompt ? tr("登录失败后将用原会话重试上次指令，请确认仍为同一账号。") : ''),
                  ))
                )
                  throw Error('已取消后续调用。');
                await validate();
                guard();
                checkBudget(dir);
                if (!calls) {
                  await checkStart();
                } else {
                  const current = await G.headSha(cwd);
                  if (!current || !(await G.isAncestor(dir, source.head, current))) throw stale();
                  await checkedTaskTree(dir, 'work', checkout.runId, current, dir);
                }
                guard();
                if (member.engine === 'hub') markDispatch();
              },
            },
            initialPrompt,
            {
              cwd,
              signal,
              timeoutMs: recipient.timeoutMs,
              resumeId,
              recheckAfterQueue: async () => {
                await validate();
                if (member.engine === 'native' && !calls) return checkStart();
                const head = await G.headSha(cwd);
                if (!head || !(await G.isAncestor(dir, source.head, head))) throw stale();
                await checkedTaskTree(dir, 'work', checkout.runId, head, dir);
                guard();
              },
              usageTag: tag,
              ...progress.observe(cwd, checkout.key, validation.observe),
            },
          );
        const execute = () => member.engine === 'hub' && input.grouped ? withHubCapacity(sharedSlot, work) : work();
        const binding = input.binding;
        const result = await (binding
          ? withTurnLimit(dir, member.id, round.id, {
              ...binding,
              validate: async () => {
                await binding.validate();
                await validate();
                guard();
                // Budget consent can wait after beforeDispatch. Only the first
                // call must start clean; assistance and steer can see live edits.
                if (!dispatched) await checkStart();
              },
              reserve: (...args: Parameters<typeof binding.reserve>) => {
                // A grant can still be refused at the meter, even after queue
                // admission. A steer/refund cannot restore an in-flight turn.
                if (!dispatched) continuation.checkCheckout();
                const refund = binding.reserve(...args);
                if (dispatched) return refund;
                try {
                  invalidateCheckout();
                } catch (error) {
                  refund();
                  throw error;
                }
                return () => {
                  // The meter knows the first call never left the process
                  // or the adapter explicitly proved a preflight refusal.
                  checkout.nativeId = resumeId;
                  checkout.codexUsage = priorUsage;
                  dispatched = false;
                  refund();
                };
              },
            }, execute)
          : execute());
        guard();
        if (!result.ok)
          throw Error(
            result.errorKind === 'rate-limit'
              ? '成员额度受限，没有改派。'
              : result.errorKind === 'auth'
                ? '请先登录原成员。'
                : '成员执行未成功，没有自动重试。',
          );
        if (continuing && (result.sessionId !== resumeId || round.continuity !== 'verified'))
          throw Error('未收到同一原生会话的回执，已停止后续阶段。');
        Object.assign(round, workReply(result.text));
        nextId = member.resume === 'native' ? result.sessionId : undefined;
        if (calls === 1 && (round.continuity === 'new' || round.continuity === 'verified'))
          commitAdvice = hints.commit;
        if (nextId && nextId === codex.thread && !round.liveInput) nextUsage = codex.total;
      } finally {
        progress.clear();
      }
      stage('finishing', '成员已返回，正在整理改动');
      await validate();
      guard();
      const before = await G.headSha(cwd);
      if (!before || !(await G.isAncestor(dir, source.head, before))) throw stale();
      await checkedTaskTree(dir, 'work', checkout.runId, before, dir);
      await G.commitAll(cwd, 'agent-hub: work session ' + round.id);
      const head = await G.headSha(cwd);
      if (!head || head === source.head) throw Error(noChange);
      if (!(await G.isAncestor(dir, before, head))) throw stale();
      await checkedTaskTree(dir, 'work', checkout.runId, head, dir);
      guard();
      const expected = await checkedTaskTree(dir, '_delivery', round.id, source.head, dir);
      if (expected.dir !== targetDir) throw stale();
      assertProject(targetDir, targetKey);
      guard();
      await G.publish(targetDir, source.head, 'refs/heads/' + expected.branch, head);
    },
  }).catch((error) => {
    // A cancelled/failed CLI may have changed its checkout or its own conversation.
    // Keep that directory for inspection, and start from the last reviewed snapshot
    // on the next explicit dispatch. Never resume the failed CLI automatically.
    if (dispatched) item.checkout = undefined;
    throw error;
  });
  item.candidateKey = projectKey(join(workRoot(dir, round.id), '_delivery'));
  session.candidateId = round.id;
  if (item.checkout) {
    item.checkout.head = delivery.head;
    item.checkout.nativeId = nextId;
    item.checkout.codexUsage = nextUsage;
    commitAdvice?.(nextId);
  }
  round.files = delivery.files;
  round.head = delivery.head;
  round.canReview = true;
  round.phase = 'pending';
  rememberNativeTurn(item, round, input.binding?.grantId);
  round.message =
    round.verification === 'failed' ? '检查未通过，可继续修正。当前版本不能采纳。' : '已保留候选，请审阅或继续修改。';
}
