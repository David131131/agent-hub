import { approvalReferences, boundReferences, referenceBinding, referenceDispatch } from './taskReferences.js';
import {joinCheckFor,stagesRequested} from './strategyShape.js';
import {strategyFor,checkStrategy,mergedAssignment,goalUsage,acceptanceLine} from './strategy.js';
import { planAdvice, progressAdvice, reassignmentOffers, uncertainDelivery } from './leadAdvice.js';
import type { Reassignment } from '../src/shared/coordination.js';
import { tr } from '../src/i18n/index.js';
import { repairBrief } from '../src/shared/repairBrief.js';
import { createHash, randomUUID } from 'node:crypto';
import { providerId } from '../../src/core/registry.js';
import { loadConfig } from '../../src/core/config.js';
import { inspectRepairSource } from '../../src/core/desktopRepair.js';
import { normalizePlan } from '../../src/core/plan.js';
import { schedule } from '../../src/core/scheduling.js';
import { overrideFor, previewAssignments, proposalAssignments } from '../../src/core/router.js';
import { applyUsageSettings } from '../../src/core/usage.js';
import { usageSettings, checkBudget } from '../../src/core/usageStore.js';
import type {
  CoordinationAction,
  CoordinationChoice,
  CoordinationGrant,
  CoordinationRecord,
  CoordinationSetup,
  TaskGrant,
} from '../src/shared/coordination.js';
import type { Plan, ChatMessage } from '../src/shared/types.js';
import type { WorkState, WorkCommand } from '../src/shared/workSessions.js';
import type { ProjectSessions } from './sessions.js';
import { coordinationAction } from './coordinationSchema.js';

interface Work {
  controlGoal(dir:string,action:import('../src/shared/goals.js').GoalAction):Promise<CoordinationRecord>;
  recoverGoal(dir:string,record:CoordinationRecord,hooks:import('./workSessions/coordination.js').CoordinationHooks):Promise<CoordinationRecord>;
  searchStatus(dir:string, id:string): string | undefined;
  reassignCoordination(dir:string, input:Reassignment): Promise<CoordinationRecord>;
  command(dir: string, action: WorkCommand): WorkState;
  isCoordinating(dir: string): boolean;
  startCoordination(
    dir: string,
    grant: CoordinationGrant,
    hooks: import('./workSessions/coordination.js').CoordinationHooks,
    draft?: boolean,
  ): Promise<CoordinationRecord>;
  coordinationStatus(dir: string, id: string): Promise<CoordinationRecord>;
  stopCoordination(dir: string, id: string, taskId?: string): Promise<CoordinationRecord>;
}
type Sessions = Pick<ProjectSessions, 'coordinationContext' | 'getRouting' | 'assertFree'>;
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const changed = () => Error('计划、项目版本、成员或授权已经变化，请重新核对。');
const settings = (dir: string) => applyUsageSettings(loadConfig(dir), usageSettings(dir));
function ordered(msg: ChatMessage) {
  const { plan } = normalizePlan(msg.plan);
  if (!plan || plan.tasks.length > 8 || msg.planErrors?.length)
    throw Error('请使用原计划执行入口，或先把持续开发调整为一到八个阶段。');
  const { waves, collisions } = schedule(plan);
  return {
    plan: { ...plan, tasks: waves.flat() },
    forcedSequence: collisions.length
      ? '可能改动相同的文件，后者基于前者的候选继续。'
      : waves.length > 1
        ? '第二项需要第一项的成果。'
        : undefined,
  };
}
export function bindTasks(plan: Plan, setup: CoordinationSetup, choice: CoordinationChoice): TaskGrant[] {
  const { tasks, callLimit, afterFirst, combine } = choice;
  const folded=choice.strategy==='solo'||choice.strategy==='review';
  checkStrategy(plan,setup,choice);
  const join = choice.strategy==='parallel' && setup.joinCheck;
  if (callLimit < (folded?1:tasks.length) || (tasks.length === 1 && (afterFirst || combine)))
    throw Error('请检查任务数、顺序和授权次数。');
  if (choice.autonomy ? combine || afterFirst !== (tasks.length > 1) || tasks.slice(1).some(t=>t.sessionId)
       : !folded && (tasks.length>2 || (!join && plan.tasks.length>2))) throw changed();
  const seen = new Set<string>();
  const used = new Set<string>();
  let prior = -1;
  const selected = tasks.map((t) => {
    const i = plan.tasks.findIndex((p) => p.id === t.taskId);
    if (i <= prior || !plan.tasks[i].dependsOn.every((id) => seen.has(id)))
      throw Error('无法移除前置任务、重复任务或调换依赖顺序。');
    prior = i;
    seen.add(t.taskId);
    return { ...plan.tasks[i], title: t.title };
  });
  if (
    !folded && !afterFirst &&
    ((tasks.length > 1 && !join && setup.forcedSequence) || schedule({ ...plan, tasks: selected }).waves.length > 1)
  )
    throw Error('两项有依赖或修改相同文件，请按顺序执行。');
  const bound=tasks.map((item, i) => {
    const member = setup.members.find((m) => m.id === item.member && !m.blocked);
    if (!member || (item.liveInput && !member.liveInput)) throw Error('所选成员当前不可用或不支持实时补充。');
    const session = setup.sessions.find((s) => s.id === item.sessionId);
    if (item.sessionId) {
      if (!session || session.member !== item.member || session.blocked || used.has(item.sessionId)) throw changed();
      if (i === 1 && afterFirst && (session.candidateId || session.lastId)) throw Error('依赖任务需要新的工作会话。');
      used.add(item.sessionId);
    }
    const task = selected[i];
    const prompt = [
      task.instructions!==plan.goal && task.instructions.startsWith(plan.goal) &&
        item.title===plan.goal && plan.tasks.length===1 ? '' : '目标：' + plan.goal,
      item.title !== plan.goal ? '本项：' + item.title : '',
      task.instructions !== plan.goal && task.instructions !== item.title ? task.instructions : '',
      acceptanceLine(task.acceptance,plan.goal,item.title,task.instructions),
      '只处理这项分工，说明实际改动、验证结果与未验证项。不要发布或采纳改动。',
    ]
      .filter(Boolean)
      .join('\n');
    if (prompt.length > 16000 || prompt.includes('\0')) throw Error('本项内容过长或含无效字符，请精简计划。');
    return {
      ...item,
      fingerprint: member.fingerprint,
      label: member.label,
      prompt,
      acceptance: task.acceptance,
      lastId: session?.lastId,
      candidateId: session?.candidateId,
      reason:
        setup.suggested.tasks.find((s) => s.taskId === item.taskId)?.member === item.member
          ? setup.reasons[item.taskId]
          : '用户调整分工',
    };
  });
  return folded ? mergedAssignment(plan,bound) : bound;
}
export function approvalText(dir: string, setup: CoordinationSetup, grant: CoordinationGrant) {
  return [
    dir + ' · ' + grant.ref + ' · ' + grant.base.slice(0, 12),
    ...(grant.strategy==='continue' ? [tr('由同一成员在原工作目录续接。无法确认原生会话时停止。')] :
      grant.strategy==='review' ? [tr('本次只授权开发。独立复核需另行确认。')] :
      grant.strategy==='solo' ? [tr('将所有任务合成一次开发请求。')] : []),
    ...(grant.autonomy ? [
      tr('持续开发 · 按顺序在隔离候选上推进，直至完成、受阻或授权到期。'),
      tr('自主程度')+' · '+tr(({confirm:'逐步确认',smart:'智能推进',auto:'授权内自主'})[grant.autonomy.mode]),
      tr('修复上限')+' '+grant.autonomy.repairs+' · '+tr('调整上限')+' '+grant.autonomy.adjustments+' · '+
        tr('交接上限')+' '+grant.autonomy.handoffs,
      ...(grant.backupMembers?.length?[tr('可接收原任务和候选文件的接手成员')+' · '+grant.backupMembers.map(m=>m.label).join(' / ')]:[]),
      tr('每个后续阶段会读取上一阶段的候选文件。不会自行发布、安装依赖或扩大权限。'),
    ] : [grant.tasks.length === 1
      ? tr("单人工作")
      : (grant.afterFirst ? tr("第二位成员将读取第一位的候选文件，按顺序修改。") : tr("两项独立工作，按可用名额启动。")) +
        (grant.combine ? tr("完成后尝试组合并检查。") : tr("分别保留候选。"))]),
    tr("最多 ") + grant.callLimit + tr(" 次模型调用 · ") + grant.minutes + tr(" 分钟 · ") + tr(setup.permission),
    ...(grant.tokenAlert ? [tr("本次委托累计报告 ") + grant.tokenAlert.toLocaleString() + tr(" Token 后，后续每次派发前询问。已在执行的调用仍会消耗用量。")] : []),
    tr("沿用项目验收设置。仅在可信项目中继续，运行代码可能访问本机文件和网络。所选成员可读取项目，工作内容可能发送至其服务。不会自动采纳。"),
    tr("复用会话会带入已有上下文。若切换过外部账号，请取消并新建会话。"),
    ...(grant.joinCheck ? [
      tr('组合验收清单')+' · '+grant.joinCheck.title,
      tr('仅运行已配置的检查，不派发第三项。其余要求需人工核对。'),
      grant.joinCheck.instructions, ...(grant.joinCheck.acceptance ? [grant.joinCheck.acceptance] : []),
    ] : []),
    ...grant.tasks.map((t, i) =>
      [
        String(i + 1) +
          '. ' +
          t.label +
          (i>0 && grant.strategy==="continue" ? tr(" · 续接上一阶段的原生会话") : t.sessionId ? tr(" · 续接 ") + setup.sessions.find((s) => s.id === t.sessionId)?.title : tr(" · 新会话")),
        t.candidateHead ? tr("候选 ") + t.candidateHead.slice(0, 12) : '',
        t.liveInput ? tr("启用实时补充，发送仍需确认。") : '',
        t.prompt,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ].join('\n\n');
}

export class LeadCoordinator {
  private confirming = new Set<string>();
  constructor(
    private sessions: Sessions,
    private work: Work,
    private confirm: (detail: string, signal?: AbortSignal, continuous?:boolean) => Promise<boolean>,
  ) {}
  private context(dir: string, cid: string, messageId: string) {
    const { workspace, identity } = this.sessions.coordinationContext(dir, cid);
    const message = workspace.state.messages.find((m) => m.id === messageId);
    if (!message?.plan || message.role !== 'lead') throw changed();
    return { workspace, identity, message };
  }
  private async prepare(dir: string, cid: string, mid: string) {
    const before = this.context(dir, cid, mid);
    before.workspace.pendingPlan(mid);
    const [routing, git] = await Promise.all([
      this.sessions.getRouting(dir),
      inspectRepairSource(dir, undefined, 'coordination').catch(() => undefined),
    ]);
    const { workspace, message, identity } = this.context(dir, cid, mid);
    workspace.pendingPlan(mid);
    if (before.identity !== identity || (git && git.key !== identity)) throw changed();
    const { plan, forcedSequence } = ordered(message);
    const state = this.work.command(dir, { type: 'list' });
    if (state.projectKey !== identity) throw changed();
    const config = settings(dir);
    const tokenAlert = usageSettings(dir).tokenAlert;
    const policy = workspace.state.permissionMode;
    const members = state.members.map(m => config.smartRouting.enabled &&
      (routing.remaining?.[providerId(m.id)] ?? routing.remaining?.[m.id]) === 0
      ? { ...m, blocked: m.blocked ?? '额度已用完，请重新选择。' } : m);
    const eligible = new Set(members.filter((m) => !m.blocked).map((m) => m.id));
    const named = proposalAssignments(plan.tasks, message.overrides);
    const suggestions = previewAssignments(schedule(plan).waves, config, eligible, routing, named);
    const reasons: Record<string, string> = Object.create(null);
    const tasks = plan.tasks.map((t) => {
      const result = suggestions.get(t.id)!;
      const manual = overrideFor(message.overrides, t.id);
      const member = named[t.id] ?? result.agent;
      reasons[t.id] = !eligible.has(member)
        ? '原选择不可用，请明确选择其他成员。'
        : manual
          ? '沿用你在计划中指定的成员'
          : t.agent
            ? '按 Lead 计划指定的成员'
            : result.reason;
      return { taskId: t.id, title: t.title.trim().replace(/\s+/g, ' ').slice(0, 120), member };
    });
    const sessions = state.sessions.map((s) => ({
      id: s.id,
      member: s.member.id,
      title: s.title,
      lastId: s.rounds.at(-1)?.id,
      candidateId: s.candidateId,
      candidateHead: s.rounds.find((r) => r.id === s.candidateId)?.head,
      blocked:
        s.blocked ||
        (!members.some((m) => m.id === s.member.id && m.fingerprint === s.member.fingerprint && !m.blocked)
          ? '成员已变更'
          : undefined),
    }));
    const base = git?.base ?? '',
      ref = git?.ref ?? '';
    const references = boundReferences(workspace.state, message);
    const authorization = digest([cid, mid, identity, policy, plan, message.overrides, config, ...(references.length ? [references] : [])]);
    const request = workspace.state.messages.slice(0,workspace.state.messages.indexOf(message)).reverse().find(m=>m.role==='user')?.content ?? '';
    const joinCheck = joinCheckFor(plan,request,!!named[plan.tasks[2]?.id]);
    const revision = digest([
      authorization,
      base,
      ref,
      members,
      sessions,
      state.groups,
      state.remaining,
      tokenAlert,
      state.revision,
      joinCheck, tasks,
    ]);
    const setup: CoordinationSetup = {
      projectKey: identity,
      revision,
      base,
      ref,
      members,
      sessions,
      reasons,
      joinCheck,
      forcedSequence,
      permission:
        policy === 'full' ? '完全访问，可能修改工作目录外的文件' : policy === 'ask' ? '请求批准' : '自动批准（限常规操作）',
      suggested: {
        tasks,
        afterFirst: !!forcedSequence || tasks.length>2 || (tasks.length===2 && stagesRequested(request)),
        combine: tasks.length === 2,
        minutes: 30,
        ...(tokenAlert ? { tokenAlert } : {}),
        callLimit: Math.max(tasks.length, Math.min(state.remaining ?? 12, tasks.length * 2)),
      },
      blocked:
        state.warning ||
        state.busy ||
        (!eligible.size
          ? '没有可用的执行成员，请先配置项目团队。'
          : !git
            ? '协调执行需要干净、已提交的 Git 分支。可以先保存分工草稿。'
            : undefined),
      draftOnly: !state.warning && !state.busy && !!eligible.size && !git,
      remaining: state.remaining,
    };
    setup.advice = planAdvice(plan,setup);
    const pins = plan.tasks.flatMap(t=>named[t.id]??[]);
    const manualOverride=plan.tasks.some(t=>!!overrideFor(message.overrides,t.id));
    setup.strategy=strategyFor(plan,setup,pins,message.leadSkills,request,manualOverride);
    if(message.leadRoute?.reason==='manual' && setup.strategy)
      setup.strategy={...setup.strategy,recommended:'manual',reason:'assigned'};
    // A change of recommendation, eligibility or skill settings between
    // preview and the native approval dialog invalidates the proposal.
    setup.revision=digest([revision,setup.strategy]);
    return { setup, plan, authorization, references };
  }
  private async authorize(
    dir: string,
    cid: string,
    mid: string,
    action: Extract<CoordinationAction, { choice: unknown }>,
  ) {
    const draft = action.type === 'draft';
    const { setup, plan, authorization, references } = await this.prepare(dir, cid, mid);
    if (setup.revision !== action.revision) throw changed();
    if (setup.blocked && !(draft && setup.draftOnly)) throw Error(setup.blocked);
    const verify = () => {
      this.sessions.assertFree(dir);
      if (this.work.isCoordinating(dir)) throw Error('本项目已有协调任务。');
      if (!draft) checkBudget(dir, action.choice.strategy==='solo'||action.choice.strategy==='review'?1:action.choice.tasks.length);
    };
    verify();
    const tasks = bindTasks(plan, setup, action.choice);
    const grant: CoordinationGrant = {
      ...action.choice,
      ...(action.choice.strategy==='parallel' && setup.joinCheck ? {joinCheck:setup.joinCheck} : {}),
      ...(action.choice.autonomy ? {authorization, backupMembers:action.choice.autonomy.backups.map(id=>{
        const m=setup.members.find(m=>m.id===id&&!m.blocked);
        if(!m)throw changed();
        return m;
      })}:{}),
      id: randomUUID(),
      conversationId: cid,
      messageId: mid,
      revision: setup.revision,
      projectKey: setup.projectKey,
      base: setup.base,
      ref: setup.ref,
      goal: plan.goal,
      tasks,
      expiresAt: 0,
    };
    for (const t of tasks)
      if (t.sessionId && t.candidateId) {
        t.candidateHead = setup.sessions.find((s) => s.id === t.sessionId)?.candidateHead;
        if (!t.candidateHead) throw changed();
      }
    if (!draft) {
      for (const t of tasks)
        if (t.sessionId && t.candidateId) {
          const pin = await inspectRepairSource(dir, t.candidateId, t.sessionId);
          if (pin.key !== grant.projectKey || pin.base !== grant.base || pin.ref !== grant.ref) throw changed();
          if (t.candidateHead !== pin.head) throw changed();
        }
      if (!(await this.confirm(approvalReferences(grant, references) + approvalText(dir, setup, grant)))) throw Error('已取消，没有开始协调。');
      const again = await this.prepare(dir, cid, mid);
      if (again.setup.revision !== grant.revision || again.setup.blocked) throw changed();
      verify();
    }
    grant.expiresAt = Date.now() + grant.minutes * 60000;
    let claimed = false;
    const check = () => {
      const { message, identity, workspace } = this.context(dir, cid, mid);
      if (claimed) {
        if (message.coordinationId !== grant.id) throw changed();
      } else workspace.pendingPlan(mid);
      if (
        authorization !==
        digest([
          cid,
          mid,
          identity,
          workspace.state.permissionMode,
          ordered(message).plan,
          message.overrides,
          settings(dir),
          ...referenceBinding(workspace.state, message),
        ])
      )
        throw changed();
      if (Date.now() >= grant.expiresAt) throw Error('协调授权已过期。');
      return workspace;
    };
    return this.work.startCoordination(
      dir,
      grant,
      {
        references: draft ? undefined : referenceDispatch(dir, grant, references),
        confirmBudget: async (used, missing, member, signal) => {
          check();
          const yes = await this.confirm([
            tr("用量提醒 · ") + dir,
            tr("本次委托已报告 ") + used.toLocaleString() + tr(" Token，达到 ") + grant.tokenAlert?.toLocaleString() + tr(" 的提醒值。"),
            ...(missing ? [missing + tr(" 次调用未单独报告用量。")] : []),
            tr("下一次将调用 ") + member + tr("。本次确认只允许继续一次，正在执行的工作仍会产生消耗。"),
            tr("可取消这次派发，回到工作会话缩小范围。"),
          ].join('\n\n'), signal,!!grant.autonomy);
          signal.throwIfAborted();
          check();
          return yes;
        },
        claim: () => {
          if (claimed) throw changed();
          check().bindCoordination(mid, grant.id);
          claimed = true;
        },
        validate: async () => {
          check();
        },
      },
      draft,
    );
  }
  private async recover(dir:string,cid:string,mid:string,record:CoordinationRecord) {
    const {grant,progress}=record;
    if(!progress?.canRecover || !grant.autonomy || !grant.authorization || this.confirming.has(grant.projectKey)) throw changed();
    const check=()=>{
      const {workspace,identity,message}=this.context(dir,cid,mid);
      if(identity!==grant.projectKey || message.coordinationId!==grant.id ||
        digest([cid,mid,identity,workspace.state.permissionMode,ordered(message).plan,message.overrides,settings(dir),...referenceBinding(workspace.state,message)])!==grant.authorization ||
        Date.now()>=grant.expiresAt)throw Error(tr('原授权已到期或配置已变化，请重新规划。'));
    };
    check();
    this.confirming.add(grant.projectKey);
    try {
      const state=this.work.command(dir,{type:'list'});
      const {workspace, message} = this.context(dir,cid,mid);
      const references = boundReferences(workspace.state, message);
      const remaining=grant.tasks.slice(progress.current);
      if(remaining.some(t=>t.lastId || t.sessionId || t.candidateId ||
        !state.members.some(m=>m.id===t.member && m.fingerprint===t.fingerprint && !m.blocked)))throw changed();
      checkBudget(dir,remaining.length);
      if(!await this.confirm([
        ...(references.length ? [approvalReferences(grant, references)] : []),
        tr('恢复未派发的阶段，不重做已完成的工作。'),dir,grant.goal,
        tr('沿用原授权，到期时间')+' '+new Date(grant.expiresAt).toLocaleString(),
        tr('剩余调用')+' '+(grant.callLimit-record.calls),
        ...remaining.map(t=>t.label+' · '+t.prompt),
        tr('修复上限')+' '+grant.autonomy.repairs+' · '+tr('交接上限')+' '+grant.autonomy.handoffs,
        ...(grant.backupMembers?.map(m=>m.label)??[]),
      ].join('\n\n'))) throw Error(tr('已取消恢复。'));
      check();
      return await this.work.recoverGoal(dir,record,{
        references: referenceDispatch(dir, grant, references),
        claim:()=>{throw changed();},validate:async()=>check(),
        confirmBudget:async(used,_,member,signal)=>{
          check();
          const ok=await this.confirm([tr('达到 Token 提醒值。仅授权下一次调用？'),dir,member,String(used)].join('\n'),signal,true);
          check();
          return ok && !signal.aborted;
        },
      });
    } finally {this.confirming.delete(grant.projectKey);}
  }
  private advise(dir: string, cid: string, mid: string, record: CoordinationRecord) {
    const {identity,workspace,message}=this.context(dir,cid,mid);
    const {grant}=record;
    if (identity!==grant.projectKey || grant.messageId!==mid || grant.conversationId!==cid || message.coordinationId!==grant.id)
      throw changed();
    // In a work round "waiting" also covers the native concurrency queue.
    // Keep the stored phase unchanged, and only point to a real assistance request.
    const tasks=record.tasks.map((task,i)=>{
      // Each stage is a checkpoint. Only the latest candidate represents
      // the entire chain and should offer one-click review here.
      if (record.progress && i < record.tasks.length-1 && task.round?.phase==='pending' &&
          record.tasks.slice(i+1).some(t=>t.round?.head && t.evidence==='current')) {
        return {...task,round:{...task.round,canReview:false}};
      }
      if ((task.phase==='waiting'||task.phase==='running') && !task.round?.awaitingApproval &&
          (task.round?.live?.stage==='queued'||(task.sessionId && this.work.searchStatus(dir,task.sessionId)==='queued')))
        return {...task,phase:'queued' as const};
      return task;
    });
    const snapshot={...record,tasks};
    const advice=progressAdvice(snapshot);
    if (record.ended && tasks.some(t=>!t.reassigned &&
        (t.phase==='blocked' || t.phase==='failed' || t.round?.verification==='failed'))) {
      const state=this.work.command(dir,{type:'list'});
      advice.offers=reassignmentOffers(snapshot,state,workspace.state.permissionMode);
    }
    return {...snapshot,advice};
  }
  async handle(dir:string, cid:string, mid:string, input:CoordinationAction): Promise<CoordinationSetup | CoordinationRecord> {
    const result=await this.execute(dir,cid,mid,input);
    if(!('grant' in result))return result;
    const advised=this.advise(dir,cid,mid,result);
    const {message,workspace}=this.context(dir,cid,mid);
    const submitted=message.demandId && workspace.state.messages.find(m=>m.role==='user'&&m.demandId===message.demandId)?.timestamp;
    const usage=await goalUsage(dir,result,message.demandId,message.leadRoute?.level==='local',submitted);
    return {...advised, usage};
  }
  private async execute(dir: string, cid: string, mid: string, input: CoordinationAction) {
    const action = coordinationAction.parse(input);
    const { workspace, message, identity } = this.context(dir, cid, mid);
    if (action.type === 'prepare') return (await this.prepare(dir, cid, mid)).setup;
    if ('choice' in action) {
      if (this.confirming.has(identity)) throw Error('请先完成当前确认。');
      this.confirming.add(identity);
      try {
        return await this.authorize(dir, cid, mid, action);
      } finally {
        this.confirming.delete(identity);
      }
    }
    if (message.coordinationId !== action.id) throw changed();
    // Do not wait for a potentially expensive Git snapshot before taking control.
    if(action.type==='goal' && action.action!=='recover')
      return this.work.controlGoal(dir,action);
    const record = await this.work.coordinationStatus(dir, action.id);
    const { grant } = record;
    if (
      grant.id !== action.id ||
      grant.messageId !== mid ||
      grant.projectKey !== identity ||
      grant.conversationId !== cid
    )
      throw changed();
    const latest = this.context(dir, cid, mid);
    if (latest.identity !== identity || latest.message.coordinationId !== action.id) throw changed();
    if (action.type === 'status') return record;
    if (action.type === 'goal') {
      if(record.progress?.revision!==action.revision)throw changed();
      return this.recover(dir,cid,mid,record);
    }
    if (action.taskId && !grant.tasks.some((t) => t.taskId === action.taskId)) throw changed();
    if (action.type === 'stop') return this.work.stopCoordination(dir, action.id, action.taskId);
    if (action.type==='reassign') {
      // Confirmation is the explicit draft preview in the card. Nothing is
      // dispatched here. A future worker run requires its own approval.
      if (this.confirming.has(identity) || this.work.isCoordinating(dir)) throw changed();
      this.sessions.assertFree(dir);
      const offer=this.advise(dir,cid,mid,record).advice.offers?.find(o=>o.taskId===action.taskId);
      if (!offer || action.revision!==offer.revision ||
          !offer.members.some(m=>m.id===action.member && m.fingerprint===action.fingerprint && !m.blocked))
        throw Error('接手草稿已失效，请刷新分工。');
      this.confirming.add(identity);
      try {
        return await this.work.reassignCoordination(dir,{
          id:grant.id,projectKey:identity,taskId:action.taskId,member:action.member,
          fingerprint:action.fingerprint,text:offer.text,
        });
      } finally {
        this.confirming.delete(identity);
      }
    }
    const task = record.tasks.find((t) => t.taskId === action.taskId);
    const member = grant.tasks.find((t) => t.taskId === action.taskId);
    const round = task?.round;
    if (
      !record.ended ||
      !round ||
      !member ||
      !task?.sessionId || task.reassigned || uncertainDelivery(task) ||
      (round.head ? task.evidence!=='current' : !!task.evidence) ||
      !(round.phase === 'failed' || round.verification === 'failed') ||
      latest.message.repairDrafts?.includes(action.taskId)
    )
      throw Error('没有可追加的修复草稿，请查看原工作会话。');
    this.sessions.assertFree(dir);
    const state = this.work.command(dir, { type: 'list' });
    const session = state.sessions.find((s) => s.id === task.sessionId);
    if (
      state.projectKey !== identity ||
      !session ||
      session.blocked ||
      session.member.id !== member.member ||
      !state.members.some((m) => m.id === member.member && m.fingerprint === member.fingerprint && !m.blocked) ||
      session.member.fingerprint !== member.fingerprint ||
      session.rounds.at(-1)?.id !== round.id ||
      (round.head && session.candidateId !== round.id)
    )
      throw changed();
    const marker = '[修复草稿 ' + round.id + ']';
    const text = repairBrief(round, member.title);
    if (!session.draft.includes(marker))
      this.work.command(dir, {
        type: 'draft',
        projectKey: identity,
        id: session.id,
        text: [session.draft, text].filter(Boolean).join('\n\n'),
      });
    workspace.bindCoordination(mid, grant.id, action.taskId);
    return record;
  }
}
