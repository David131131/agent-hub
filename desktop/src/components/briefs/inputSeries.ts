import type { UsagePeriod, UsageRecord } from '../../../../src/core/usage.js';

export interface InputBucket {
  at:number;
  calls:number;
  reported:number;
  input:number;
  includedCache:number;
  cacheReports:number;
}

// Group in the user's local time. Scope-unknown counters can contain earlier
// turns. Only labelled, included cache reads are a subset of reported input.
export function inputSeries(records:UsageRecord[],period:UsagePeriod) {
  const points=new Map<number,InputBucket>();
  for(const row of records){
    const time=new Date(row.start);
    if(!Number.isFinite(time.getTime()))continue;
    if(period==='today')time.setTime(row.start-(time.getMinutes()*60000+time.getSeconds()*1000+time.getMilliseconds()));
    else time.setHours(0,0,0,0);
    const at=time.getTime();
    const point=points.get(at)??{at,calls:0,reported:0,input:0,includedCache:0,cacheReports:0};
    points.set(at,point);
    point.calls++;
    const u=row.tokenUsage;
    if(!u || u.scope==='unknown'||row.result==='started'||u.input==null||!Number.isSafeInteger(u.input)||u.input<0)continue;
    point.reported++;
    point.input+=u.input;
    if(u.cacheInInput===true && u.cacheRead!=null && u.cacheRead>=0 && u.cacheRead<=u.input && Number.isSafeInteger(u.cacheRead)){
      point.includedCache+=u.cacheRead;
      point.cacheReports++;
    }
  }
  return [...points.values()].sort((a,b)=>b.at-a.at);
}
