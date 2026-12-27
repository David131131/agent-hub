import type {Plan,AgentId} from '../src/shared/types.js';
import type {CoordinationChoice,CoordinationSetup,StrategyAdvice,TaskGrant,GoalUsage,CoordinationRecord} from '../src/shared/coordination.js';
import {separateTester} from '../../src/core/leadIntent.js';
import {schedule, writeTargets} from '../../src/core/scheduling.js';
import { hasSupportingTasks, stagesRequested } from './strategyShape.js';
import {skillIds,skillSettings} from '../../src/core/leadSkills/index.js';
import {usageReport} from '../../src/core/usageStore.js';
import type {UsageRecord} from '../../src/core/usage.js';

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

// Filter exact IDs, never approximate by project-wide totals or nearby timestamps.
export function goalTotals(rows:UsageRecord[],grantId:string,demandId?:string,partial=false,workerCalls=0):GoalUsage{
  const match=rows.filter(r=>r.grantId===grantId || (!!demandId && r.demandId===demandId&&!r.grantId))
    .sort((a,b)=>a.start-b.start)
    // A provider can report a cumulative thread count with no verifiable baseline.
    // Leave the original record intact but never sum it as a fresh turn.
    .map(r=>r.tokenUsage?.scope==='unknown' ? {...r,tokens:undefined,tokenUsage:undefined} : r);
  // A start record can survive a crash. Only the live meter can attest an outstanding call.
  // Planning receipts persist with chat history, so never copy transient state into them.
  const pending=(r:UsageRecord)=>!!grantId && r.grantId===grantId && r.result==='started' && r.inFlight===true && r.tokens==null;
  const planning=match.filter(r=>!r.grantId && r.kind!=='media');
  const sum=(fn:(r:UsageRecord)=>number|undefined)=>match.reduce((s,r)=>s+(fn(r)??0),0);
  const detail=(k:'input'|'output'|'cacheRead')=>match.some(r=>r.tokenUsage?.[k]!=null)?sum(r=>r.tokenUsage?.[k]):undefined;
  return {calls:match.length,reported:match.filter(r=>r.tokens!=null).length,tokens:sum(r=>r.tokens),
    durationMs:sum(r=>r.duration),planningCalls:planning.length,planningTokens:sum(r=>!r.grantId && r.kind!=='media'?r.tokens:0),
    failedCalls:match.filter(r=>r.result==='failed').length,input:detail('input'),output:detail('output'),cacheRead:detail('cacheRead'),
    incomplete:partial||!demandId||match.filter(r=>!!r.grantId).length<workerCalls||match.some(r=>r.tokens==null&&!pending(r)),
    rows:match.map(r=>({agent:r.agent,kind:r.kind,status:r.result,tokens:r.tokens,durationMs:r.duration,
      ...(pending(r)?{inFlight:true as const}:{}),stage:r.grantId?'execution':r.kind==='media'?'media':'planning',input:r.tokenUsage?.input,output:r.tokenUsage?.output,
      promptChars:r.contextChars?.prompt,cacheRead:r.tokenUsage?.cacheRead,cacheInInput:r.tokenUsage?.cacheInInput}))};
}
// Concurrent native processes overlap. Sum their union for wall-clock time;
// the sum of individual durations is only an effort metric.
export function usageTiming(rows:UsageRecord[], start:number, end:number) {
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return {};
  const elapsedMs=end-start;
  let cursor=start, occupied=0;
  for(const r of [...rows].sort((a,b)=>a.start-b.start)) {
    if(r.duration==null||r.result==='started'||r.start<start||r.start+r.duration>end)return {elapsedMs};
    const until=r.start+r.duration;
    occupied+=Math.max(0,until-Math.max(cursor,r.start));
    cursor=Math.max(cursor,until);
  }
  return {elapsedMs,overheadMs:elapsedMs-occupied};
}
export async function goalUsage(dir:string,record:CoordinationRecord,demandId?:string,localPlan=false,submitted?:string){
  try {
    const report=await usageReport(dir,'month');
    const data=goalTotals(report.records,record.grant.id,demandId,report.incomplete,record.calls);
    if(localPlan)data.localPlan=true;
    if(demandId && !data.planningCalls && !localPlan)data.incomplete=true;
    if(record.ended && submitted && demandId){
      const rows=report.records.filter(r=>r.grantId===record.grant.id||(!r.grantId&&r.demandId===demandId));
      const times=usageTiming(rows,Date.parse(submitted),record.ended);
      if(data.incomplete)delete times.overheadMs;
      Object.assign(data,times);
    }
    return data.calls || localPlan ? data:undefined;
  }catch{return undefined;}
}
