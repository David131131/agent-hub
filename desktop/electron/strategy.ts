import type {Plan,AgentId} from '../src/shared/types.js';
import type {CoordinationChoice,CoordinationSetup,StrategyAdvice,TaskGrant,GoalUsage,CoordinationRecord} from '../src/shared/coordination.js';
import {separateTester} from '../../src/core/leadIntent.js';
import {schedule, writeTargets} from '../../src/core/scheduling.js';
import { hasSupportingTasks, stagesRequested } from './strategyShape.js';
import {skillIds,skillSettings} from '../../src/core/leadSkills/index.js';
import {usageReport} from '../../src/core/usageStore.js';
import type {UsageRecord} from '../../src/core/usage.js';
import type {Check} from '../../src/core/verification.js';

// Advice only. Renderer choices are validated again against a fresh setup.
export function strategyFor(plan:Plan,setup:CoordinationSetup,pinned:AgentId[]=[],loaded:string[]=[],request='',manualOverride=false):StrategyAdvice|undefined {
  let disabled;
  try {disabled=skillSettings().disabled;} catch {return;}
  if(disabled.includes('strategy')) return;
  const skills=Array.isArray(loaded)?skillIds.filter(id=>loaded.includes(id)):[];
  const choices=setup.suggested.tasks;
  const available=setup.members.filter(m=>!m.blocked);
  const recent=available.find(m=>m.id===choices[0]?.member);
  const member=pinned.length?available.find(m=>m.id===pinned[0]):recent??available[0];
  const primary=member?.id;
  const manual:StrategyAdvice={skills,primary,recommended:'manual',reason:'uncertain'};
  const named=new Set(pinned);
  const explicitTeam=/(分别交给|每[人位]负责|多人分工|不同成员|分别负责|different (?:agents|members))/i.test(request);
  // An unnamed second opinion already has its own review flow. Keep other
  // assignments (including a specific tester) intact in the same request.
  const assignments = request.replace(/另(?:一(?:人|(?:名|位)(?:成员|同事|开发者)?)|请|派)\s*(?:来|做|负责)?独立(?:复核|评审|审查|检查)|\banother (?:agent|member|developer) (?:to |for )?(?:(?:an? )?independent(?:ly)? (?:code )?review|(?:a )?second opinion)\b/gi,'');
  const tester = separateTester(assignments) || plan.tasks.some(t=>
    t.type==='testing' && separateTester(t.title+' '+t.instructions+' '+(t.acceptance??'')));
  if(tester || (pinned.length && !primary) || explicitTeam || disabled.includes('team')&&plan.tasks.length>1)
    return {...manual,reason:'assigned'};
  if(!primary)return manual;
  const goal=request||plan.goal;
  const review=/独立(?:复核|检查|评审|审查)|交叉(?:检查|审核)|independent(?:ly)? (?:code )?(?:review|verify|validation)|second opinion/i.test(goal);
  // The Lead can name both owners. Preserve the exact mapping while recommending
  // parallel work, without overriding a manual edit or collapsing distinct roles.
  const pair=choices.slice(0,2);
  const leadPair=!manualOverride && pinned.length===2 && named.size===2 && pair.length===2 &&
    pair.every((row,i)=>row.taskId===plan.tasks[i]?.id && row.member===pinned[i] && row.member===plan.tasks[i].agent);
  if((!pinned.length || leadPair) && !review && !stagesRequested(goal) &&
     pair.length===2 && pair[0].member!==pair[1].member && pair.every(t=>available.some(m=>m.id===t.member)) &&
     (setup.joinCheck || (plan.tasks.length===2 && !setup.forcedSequence && !setup.suggested.afterFirst &&
       plan.tasks.every(t=>writeTargets(t).size>0) && schedule(plan).waves.length===1)))
    return {...manual,recommended:'parallel',reason:'independent'};
  if(named.size>1 || plan.tasks.some((t,i)=>i>0 && !!t.agent && choices.some(row=>row.member!==t.agent)))
    return {...manual,reason:'assigned'};
  if(!disabled.includes('quality') && review)
    return {...manual,recommended:'review',reason:'review'};
  if(plan.tasks.length===1)return {...manual,recommended:'solo',reason:'one'};
  if(hasSupportingTasks(plan,goal))
    return {...manual,recommended:'solo',reason:'supporting'};
  const linked=!!setup.forcedSequence || plan.tasks.some(task=>task.dependsOn.length);
  if(linked || stagesRequested(goal)){
    const native=(m:typeof member)=>m?.engine==='native' && m.resume==='native';
    const next=native(member)?member:!pinned.length?available.find(native):undefined;
    if(next&&!disabled.includes('continuous'))return {...manual,primary:next.id,recommended:'continue',reason:'linked'};
    return {...manual,recommended:'solo',reason:'linked'};
  }
  return manual;
}

export function checkStrategy(plan:Plan,setup:CoordinationSetup,c:CoordinationChoice){
  const mode=c.strategy;
  if(!mode)return;
  const first=c.tasks[0];
  const mismatch=()=>Error('请重新核对执行策略与计划。');
  const join=mode==='parallel' && setup.joinCheck;
  if(join && (plan.tasks.length!==3 || plan.tasks[2].id!==join.taskId || !c.combine))throw mismatch();
  if(!setup.strategy||!first||c.tasks.length!==(join?2:plan.tasks.length)||
    c.tasks.some((t,i)=>t.taskId!==plan.tasks[i].id))throw mismatch();
  if(mode==='parallel'){
    if(c.tasks.length!==2||(!join&&setup.forcedSequence)||c.autonomy||c.afterFirst||first.member===c.tasks[1].member||
       schedule({...plan,tasks:plan.tasks.slice(0,2)}).waves.length!==1)throw mismatch();
    return;
  }
  if(c.tasks.some((t,i)=>t.member!==first.member||i>0&&!!t.sessionId)||c.combine)throw mismatch();
  if(mode==='continue'){
    const m=setup.members.find(m=>m.id===first.member);
    if(!c.autonomy||c.autonomy.handoffs||c.autonomy.backups.length||m?.engine!=='native'||m.resume!=='native')throw mismatch();
  } else if(c.afterFirst || c.autonomy || c.tasks.slice(1).some(t=>t.liveInput))throw mismatch();
}
// Suppress only complete, verbatim acceptance sentences already being
// sent. A substring may sit inside a negation or an unrelated example.
export function acceptanceLine(acceptance: string|undefined,...sources:string[]) {
  if (!acceptance) return '';
  const sent=new Set(sources.flatMap(s=>s.split(/(?<=[。！？；])|\n/).map(line=>line.trim())));
  return acceptance.split('\n').every(line=>sent.has(line.trim())) ? '' : '验收条件：'+acceptance;
}
export function mergedAssignment(plan:Plan,rows:TaskGrant[]):TaskGrant[]{
  if(rows.length===1)return rows;
  const prompt=['目标：'+plan.goal, ...rows.map((r,i)=>{
    const item=plan.tasks[i];
    return [(i+1)+'. '+r.title,item.instructions!==r.title && item.instructions!==plan.goal?item.instructions:'',
     acceptanceLine(item.acceptance,plan.goal,r.title,item.instructions)].filter(Boolean).join('\n');
  }), '在同一工作副本中完成以上全部要求。汇报改动、验收和未完成项。不要发布或采纳。'].join('\n\n');
  if(prompt.length>16000)throw Error('单轮材料超过上限，请精简或使用分阶段执行。');
  return [{...rows[0],prompt,acceptance:rows.map(t=>t.acceptance).filter(Boolean).join('\n')||undefined,
    title:plan.goal.trim().replace(/\s+/g,' ').slice(0,120)||rows[0].title}];
}

export interface GoalUsageContext {
  validation?: GoalUsage['validation'];
  runIds?: readonly string[];
  verifiedAt?: number;
  checks?: readonly Check[];
}

// Each reservation is one call. Match all applicable IDs in a single pass,
// never by task title, agent or timestamp (parallel calls may be identical).
function linkedCalls(rows: UsageRecord[], grantId: string, demandId?: string, runIds?: readonly string[]) {
  const runs = new Set(runIds?.filter(Boolean));
  const selected = rows.filter(row => {
    if (row.grantId && row.grantId !== grantId) return false;
    if (row.demandId && demandId && row.demandId !== demandId) return false;
    if (grantId && row.grantId === grantId) return true;
    if (row.demandId) return row.demandId === demandId;
    return !!row.runId && runs.has(row.runId);
  });
  return [...new Set(selected)].sort((a, b) => a.start - b.start);
}

type GoalRow = GoalUsage['rows'][number];
function phaseFor(row: UsageRecord): GoalRow['phase'] {
  if (row.kind === 'media') return;
  if (row.phase) return row.phase;
  switch (row.kind) {
    case 'repair': return 'repair';
    case 'review': case 'adaptive': case 'tool-test': return 'verification';
    case 'task': case 'direct': case 'conflict': return 'development';
    default: return row.grantId || row.runId ? 'development' : undefined;
  }
}

function count(value?: number) {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function describeCall(row: UsageRecord, live: boolean): GoalRow {
  // A cumulative thread total without a baseline cannot be consumed as a
  // fresh turn. Keep the original provider receipt in the underlying ledger.
  const unknown = row.tokenUsage?.scope === 'unknown';
  const usage = unknown ? undefined : row.tokenUsage;
  const tokens = unknown ? undefined : count(row.tokens);
  const phase = phaseFor(row);
  const stage = row.kind === 'media' ? 'media' : phase ? 'execution' : 'planning';
  const input = count(usage?.input);
  const cacheRead = count(usage?.cacheRead);
  let uncachedInput: number | undefined;
  if (usage?.cacheInInput === false) uncachedInput = input;
  if (usage?.cacheInInput === true && input != null && cacheRead != null && input >= cacheRead)
    uncachedInput = input - cacheRead;
  // A persisted "started" entry alone might have survived a crash.
  const pending = live && stage === 'execution' && row.result === 'started' && row.inFlight === true && tokens == null;
  return {
    agent: row.agent, kind: row.kind, status: row.result, durationMs: row.duration, tokens, stage, phase,
    ...(pending ? { inFlight: true as const } : {}), promptChars: row.contextChars?.prompt,
    input, output: count(usage?.output), cacheRead, cacheInInput: usage?.cacheInInput,
    uncachedInput, reasoning: count(usage?.reasoning),
  };
}

export function goalTotals(
  rows: UsageRecord[], grantId: string, demandId?: string, partial = false, workerCalls = 0,
  context: GoalUsageContext = {},
): GoalUsage {
  const match = linkedCalls(rows, grantId, demandId, context.runIds);
  const inGrant = (row: UsageRecord) => !!grantId && row.grantId === grantId;
  const inRun = (row: UsageRecord) => !!row.runId && !!context.runIds?.includes(row.runId);
  const details = match.map(row => describeCall(row, inGrant(row) || inRun(row)));
  const planning = details.filter(row => row.stage === 'planning');
  // An earlier attempt on this demand or a separate review is still part
  // of the total, but neither accounts for a missing grant reservation.
  const workers = grantId
    ? match.filter(r => inGrant(r) || (inRun(r) && (r.kind === 'task' || r.kind === 'repair')))
    : details.filter(row => row.stage === 'execution');
  const missing = partial || !demandId || workers.length < workerCalls;
  const detail = (key: 'input' | 'output' | 'cacheRead' | 'uncachedInput' | 'reasoning') => {
    const known = details.flatMap(row => row[key] == null ? [] : [row[key]]);
    return known.length ? known.reduce((sum, n) => sum + n, 0) : undefined;
  };
  const data: GoalUsage = {
    calls: details.length, reported: details.filter(r => r.tokens != null).length,
    tokens: details.reduce((sum, r) => sum + (r.tokens ?? 0), 0),
    durationMs: details.reduce((sum, r) => sum + (r.durationMs ?? 0), 0),
    planningCalls: planning.length, planningTokens: planning.reduce((sum, r) => sum + (r.tokens ?? 0), 0),
    failedCalls: details.filter(r => r.status === 'failed').length,
    input: detail('input'), output: detail('output'), cacheRead: detail('cacheRead'),
    uncachedInput: detail('uncachedInput'), reasoning: detail('reasoning'),
    incomplete: missing || details.some(r => r.tokens == null && !r.inFlight),
    rows: details,
  };
  if (context.validation?.length) data.validation=context.validation;
  if (context.checks) data.localChecks = context.checks.filter(c =>
    c.state === 'passed' || c.state === 'failed' || c.state === 'existing').length;
  const verified = count(context.verifiedAt);
  if (!missing && verified != null) {
    const first = match.find(r => r.kind === 'task' && phaseFor(r) === 'development' && r.continuation !== 'steer');
    if (first && (first.result !== 'started' || first.inFlight) && count(first.start) != null && first.start >= verified)
      data.handoffMs = first.start - verified;
  }
  return data;
}

// Concurrent native processes overlap. Sum their union for wall-clock time;
// the sum of individual durations is only an effort metric.
export function usageTiming(rows:UsageRecord[], start:number, end:number) {
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return {};
  const elapsedMs=end-start;
  let cursor=start, occupied=0;
  for(const r of [...rows].sort((a,b)=>a.start-b.start)) {
    if(!Number.isFinite(r.start)||r.duration==null||!Number.isFinite(r.duration)||r.duration<0||
      r.result==='started'||r.start<start||r.start+r.duration>end)return {elapsedMs};
    const until=r.start+r.duration;
    occupied+=Math.max(0,until-Math.max(cursor,r.start));
    cursor=Math.max(cursor,until);
  }
  return {elapsedMs,overheadMs:elapsedMs-occupied};
}

type Attempt = {member: AgentId; round: import('../src/shared/workSessions.js').WorkRound};
function executionContext(record: CoordinationRecord, prior: readonly Attempt[]): GoalUsageContext {
  const checks = new Map<string, Check[]>();
  const validation: NonNullable<GoalUsage['validation']> = [];
  const attempts = [
    ...prior.map(attempt => ({...attempt,priorAttempt:true})),
    ...(record.tasks ?? []).flatMap((task,i) => task.round ?
      [{member:record.grant.tasks?.[i]?.member, round:task.round,priorAttempt:false}] : []),
  ].sort((a,b) => a.round.started-b.round.started);
  for (const {member,round,priorAttempt} of attempts) {
    if (round?.id && !checks.has(round.id)) {
      checks.set(round.id, round.checks ?? []);
      if (round.validation) validation.push({...round.validation,member,priorAttempt});
    }
  }
  if (record.combination?.id) checks.set(record.combination.id, record.combination.checks ?? []);
  const events = record.progress?.events ?? [];
  return {
    runIds: [...checks.keys(), ...events.flatMap(e => e.roundId ? [e.roundId] : [])],
    checks: checks.size ? [...checks.values()].flat() : undefined,
    validation,
  };
}

interface GoalRequest extends GoalUsageContext {
  grantId: string;
  demandId?: string;
  localPlan: boolean;
  submitted?: string;
  ended?: number;
  workerCalls?: number;
}

async function readGoalUsage(dir: string, scope: GoalRequest): Promise<GoalUsage | undefined> {
  try {
    const { grantId, demandId, localPlan, submitted, ended, workerCalls, verifiedAt } = scope;
    const start = submitted ? Date.parse(submitted) : undefined;
    const report = await usageReport(dir, 'month', [], start);
    const validTime = verifiedAt != null && (start == null || verifiedAt >= start) &&
      (ended == null || verifiedAt <= ended);
    const data = goalTotals(report.records, grantId, demandId, report.incomplete, workerCalls,
      { runIds: scope.runIds, validation:scope.validation, checks: scope.checks, verifiedAt: validTime ? verifiedAt : undefined });
    if (localPlan) data.localPlan = true;
    if (demandId && !data.planningCalls && !localPlan) data.incomplete = true;
    if (ended != null && start != null && demandId) {
      const rows = linkedCalls(report.records, grantId, demandId, scope.runIds);
      const times = usageTiming(rows, start, ended);
      if (data.incomplete) delete times.overheadMs;
      Object.assign(data, times);
    }
    return data.calls || localPlan ? data : undefined;
  } catch { return undefined; }
}

export async function goalUsage(
  dir: string, record: CoordinationRecord, demandId?: string, localPlan = false, submitted?: string, verifiedAt?: number,
  prior: readonly Attempt[] = [],
) {
  return readGoalUsage(dir, {
    ...executionContext(record,prior), grantId: record.grant.id, workerCalls: record.calls,
    demandId, localPlan, submitted, verifiedAt, ended: record.ended,
  });
}

export async function goalUsageForRun(
  dir: string, demandId: string, runId: string, submitted: string | undefined, ended: number,
  localPlan: boolean, verifiedAt?: number, checks?: readonly Check[],
): Promise<GoalUsage | undefined> {
  return readGoalUsage(dir, {
    grantId: '', demandId, runIds: [runId], submitted, ended, localPlan, verifiedAt, checks,
  });
}
