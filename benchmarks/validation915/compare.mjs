// Pure local report. Input is a hand-curated, de-identified JSON file.
// Unknown/missing values are kept distinct from zero at every boundary.
import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = value => Number.isSafeInteger(value) && value>=0 ? value : null
const seconds = value => Number.isFinite(value) && value>=0 ? value : null
const numeric = (row,key) => (key==='duration'||key==='codingSeconds'?seconds:count)(row[key])
const text = value => typeof value==='string' && value.trim()===value && value.length>0 &&
  value.length<=192 && !/[<>\u0000-\u001f]/.test(value) &&
  !/^(unknown|unverified|missing|null|未上报|未知|未记录)$/i.test(value) ? value : null
const hash = value => typeof value==='string' && /^[\da-f]{64}$/i.test(value) ? value.toLowerCase() : null
const baseFields=['task','base','promptHash','seedHash','member','model','effort','cliVersion','profile']
const metrics=['total','coding','uncachedOutput','cliCalls','increments','duration','codingSeconds']
const estimates=['self','selfCount','selfUncachedOutput']
const outcomes=['passed','failed','cancelled','unverified']
const pick=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,obj[k]]))

// Only trustworthy coding figures are eligible for subtraction. Do not add
// thinking, cache or the self-test tail to the provider's reported total.
function audit(row) {
  const issues=[]
  const reported=Object.fromEntries([...metrics,...estimates,'input','cached','output','uncached','missing']
    .map(key=>[key,numeric(row,key)]))
  for(const [k,v] of Object.entries(reported))if(row[k]!=null&&v===null)issues.push('invalid:'+k)
  const {total,coding,input,cached,output,missing,cliCalls,increments,duration,codingSeconds}=reported
  const complete=missing===0
  if(!complete)issues.push(missing===null?'missing-count-unknown':'partial-report')
  const coherent=total===null||coding===null||coding<=total
  if(!coherent)issues.push('coding-exceeds-total')
  const totalsOk=complete&&coherent
  const values={total:totalsOk?total:null,coding:totalsOk?coding:null,cliCalls,increments,duration,codingSeconds}
  if(total===null)issues.push('no-total')
  if(coding===null)issues.push('no-coding')
  const splitConsistent=input!==null&&cached!==null&&output!==null&&cached<=input&&input+output===coding&&
    (row.uncached==null||reported.uncached===input-cached)&&
    (row.uncachedOutput==null||reported.uncachedOutput===input-cached+output)
  const split=totalsOk&&row.splitTrusted===true&&row.cacheInInput===true&&splitConsistent
  if(!split)issues.push(row.splitTrusted===true&&row.cacheInInput===true&&!splitConsistent?'inconsistent-split':'split-unavailable')
  values.uncachedOutput=split ? input-cached+output : null
  const {self,selfCount,selfUncachedOutput}=reported
  const method=text(row.selfMethod)
  const estimate=method!==null&&values.coding!==null&&self!==null&&self<=coding&&
    (row.selfCount==null||(selfCount!==null&&(increments===null||selfCount<=increments)&&(self===0||selfCount>0)))
  if(!estimate)issues.push(method&&self!==null&&values.coding!==null?'inconsistent-self':'self-unavailable')
  values.self=estimate?self:null
  values.selfCount=estimate?selfCount:null
  const selfSplit=estimate&&split&&selfUncachedOutput!==null&&selfUncachedOutput<=self&&
    selfUncachedOutput<=values.uncachedOutput&&self-selfUncachedOutput<=cached
  if(estimate&&row.selfUncachedOutput!=null&&!selfSplit)issues.push('self-split-unavailable')
  values.selfUncachedOutput=selfSplit?selfUncachedOutput:null
  const status=outcomes.includes(row.status)?row.status:'unverified'
  const quality=Object.fromEntries(['passed','failed','skipped'].map(k=>[k,count(row.quality?.[k])]))
  const n=Object.values(quality).every(v=>v!==null) ? quality.passed+quality.failed+quality.skipped : null
  const passed=status==='passed'&&n>0&&!quality.failed&&!quality.skipped
  if(status==='passed'&&!passed)issues.push('quality-unconfirmed')
  if(!outcomes.includes(row.status))issues.push('status-unreported')
  return {status,quality,n,passed,issues,reported,values,selfMethod:estimate?method:null}
}

function distribution(data){
  const sorted=data.filter(Number.isFinite).sort((a,b)=>a-b)
  const n=sorted.length
  if(!n)return {n:0,median:null,q25:null,q75:null,iqr:null,mad:null,min:null,max:null}
  const quantile=(q,values=sorted)=>{
    const p=(n-1)*q
    const lo=Math.floor(p),hi=Math.ceil(p)
    return values[lo]+(values[hi]-values[lo])*(p-lo)
  }
  const median=quantile(.5),q25=quantile(.25),q75=quantile(.75)
  const mad=quantile(.5,sorted.map(v=>Math.abs(v-median)).sort((a,b)=>a-b))
  return {n,median,q25,q75,iqr:q75-q25,mad,min:sorted[0],max:sorted[n-1]}
}

function pair(a,b){
  const sameChecks=a.n!==null&&a.n===b.n&&a.scope===b.scope
  const qualityPassed=sameChecks&&a.passed&&b.passed
  const selfMethod=a.selfMethod&&a.selfMethod===b.selfMethod?a.selfMethod:null
  const deltas={}
  for(const key of [...metrics,...estimates]){
    const left=a.values[key],right=b.values[key]
    if(left===null||right===null||(estimates.includes(key)&&!selfMethod)){deltas[key]=null;continue}
    const change=right-left
    const pct=change/left*100
    deltas[key]={a:left,b:right,delta:change,pct:left>0&&Number.isFinite(pct)?pct:null}
  }
  return {pair:a.pair,a:a.id,b:b.id,outcomes:[a.status,b.status],sameChecks,qualityPassed,selfMethod,deltas}
}

function summarize(pairs){
  const trends=(rows,keys)=>Object.fromEntries(keys.map(key=>{
    const items=rows.map(p=>p.deltas[key]).filter(v=>v!==null)
    return [key,{missingPairs:rows.length-items.length,...Object.fromEntries(
      ['a','b','delta','pct'].map(field=>[field,distribution(items.map(p=>p[field]))]))}]
  }))
  const methods=new Set(pairs.map(p=>p.selfMethod).filter(Boolean))
  return {pairs:pairs.length,metrics:trends(pairs,metrics),noSharedSelfMethod:pairs.filter(p=>!p.selfMethod).length,
    selfEstimates:[...methods].sort().map(method=>({method,metrics:trends(pairs.filter(p=>p.selfMethod===method),estimates)}))}
}

function legacy(input){
  if(!object(input)||!object(input.old)||!Object.values(input).every(item=>object(item)&&'coding' in item&&'base' in item))
    throw Error('Expected {a, b, runs} or the archived comparison format')
  const rows=Object.entries(input).map(([name,row],index)=>{
    const sum=(part,keys)=>count(row[part])===null||keys.some(k=>count(row[k])===null)?null:
      keys.reduce((n,k)=>n+row[k],0)===row[part]
    const inspect=audit({...row,splitTrusted:false,selfMethod:null,status:'unverified'})
    return {id:text(name)??String(index),base:text(row.base),reported:inspect.reported,
      arithmetic:{total:sum('total',['planning','generation','coding']),coding:sum('coding',['cached','uncached','output']),
        uncachedOutput:sum('uncachedOutput',['uncached','output']),self:sum('coding',['initial','self']),
        increments:sum('increments',['initialCount','selfCount']),selfSplit:sum('self',['selfCache','selfUncachedOutput'])},
      completeness:inspect.reported.missing===0?'reported':inspect.reported.missing===null?'unknown':'partial'}
  })
  return {mode:'legacy-audit-only',paired:0,rows,
    note:'旧摘要只核对加总关系。缺版本配对、模型档位、可信缓存口径和独立质量记录，不加入新 A/B。'}
}

export function compare(input) {
  if(!Array.isArray(input?.runs))return legacy(input)
  const a=text(input.a),b=text(input.b)
  if(!a||!b||a===b)throw Error('Expected two distinct versions')
  const ids=new Set()
  const rows=input.runs.map((raw,index)=>{
    if(!object(raw)||!text(raw.id)||ids.has(raw.id))throw Error('Invalid or duplicate run ID at row '+(index+1))
    ids.add(raw.id)
    const keys=Object.fromEntries(baseFields.map(k=>[k,k.endsWith('Hash')?hash(raw[k]):text(raw[k])]))
    const invalid=baseFields.filter(k=>!keys[k]&&!(k==='seedHash'&&raw.seedHash==null))
    const label=Number.isSafeInteger(raw.pair)&&raw.pair>=0?String(raw.pair):text(raw.pair)
    const version=text(raw.version)
    if(!label)invalid.push('pair')
    if(raw.scope!=null&&!text(raw.scope))invalid.push('scope')
    if(version!==a&&version!==b)invalid.push('version')
    return {id:raw.id,pair:label,version,scope:text(raw.scope),...keys,...audit(raw),invalid}
  })
  const strata=new Map(),unpaired=[],groups=[]
  for(const row of rows){
    if(row.invalid.length){unpaired.push({id:row.id,reason:'invalid-identity',fields:row.invalid});continue}
    const key=JSON.stringify(pick(row,baseFields))
    if(!strata.has(key))strata.set(key,new Map())
    const group=strata.get(key)
    if(!group.has(row.pair))group.set(row.pair,[])
    group.get(row.pair).push(row)
  }
  for(const [key,group] of strata){
    const pairs=[]
    for(const slot of group.values()){
      const left=slot.filter(row=>row.version===a),right=slot.filter(row=>row.version===b)
      if(left.length!==1||right.length!==1){
        const reason=left.length>1||right.length>1?'duplicate-arm':'no-exact-counterpart'
        for(const row of slot)unpaired.push({id:row.id,reason})
        continue
      }
      pairs.push(pair(left[0],right[0]))
    }
    if(!pairs.length)continue
    const qualified=pairs.filter(p=>p.qualityPassed)
    groups.push({key:JSON.parse(key),pairs,all:summarize(pairs),bothPassed:summarize(qualified)})
  }
  const arms=[a,b].map(version=>{
    const arm=rows.filter(row=>row.version===version)
    return {version,runs:arm.length,qualityConfirmed:arm.filter(row=>row.passed).length,
      outcomes:Object.fromEntries(outcomes.map(outcome=>[outcome,arm.filter(row=>row.status===outcome).length])),
      incomplete:arm.filter(row=>row.reported.missing!==0).length,withoutTotal:arm.filter(row=>row.values.total===null).length,
      withoutSplit:arm.filter(row=>row.values.uncachedOutput===null).length,withoutSelf:arm.filter(row=>row.values.self===null).length}
  })
  return {mode:'paired-descriptive',a,b,arms,rows,unpaired,groups,paired:groups.reduce((n,g)=>n+g.pairs.length,0),
    note:'按同题同档位配对。delta 为 B 减 A，pct 以 A 为分母。全部与双方同口径通过分列。自测仅为估计，小样本只描述观察，不推断显著性、成本或普遍节省。'}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv.length!==3)throw Error()
    const stat=lstatSync(process.argv[2])
    if(!stat.isFile()||stat.size>16*1024*1024)throw Error()
    const input=JSON.parse(readFileSync(process.argv[2],'utf8'))
    console.log(JSON.stringify(compare(input),null,2))
  }catch{
    console.error('请提供经过脱敏的本地 JSON 普通文件，核对版本、记录结构和唯一 ID。')
    process.exitCode=2
  }
}
