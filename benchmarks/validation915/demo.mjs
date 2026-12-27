// Entirely fictitious values. Useful for checking denominators without a model.
import { metadata } from './fixture.mjs'
const a='demo-a',b='demo-b',runs=[]
function sample(version,member,pair,coding,extra={}){
  const trusted=member==='demo-A'
  return {
    ...metadata,id:[version,member,pair].join('-'),pair,version,member,model:'fictitious',effort:'low',
    cliVersion:'demo-only',profile:'synthetic-no-run',status:'passed',quality:{passed:23,failed:0,skipped:0},
    total:coding+15,coding,missing:0,cliCalls:1,increments:6,duration:20,codingSeconds:12,
    input:coding-10,output:10,cached:trusted?coding-30:coding+100,cacheInInput:trusted?true:null,splitTrusted:trusted,
    self:trusted?20:null,selfCount:trusted?2:null,selfUncachedOutput:trusted?10:null,
    selfMethod:trusted?'first-check-v1':null,...extra,
  }
}
for(const [i,amount] of [85,130,75].entries()){
  runs.push(sample(a,'demo-A',i,100),sample(b,'demo-A',i,amount))
}
runs.push(sample(a,'demo-B',1,110),sample(b,'demo-B',1,90),
  sample(a,'demo-B',2,100),sample(b,'demo-B',2,85,{missing:1}),
  sample(a,'demo-B',3,90),sample(b,'demo-B',3,50,{status:'failed',quality:{passed:17,failed:6,skipped:0}}),
  sample(a,'demo-B',4,90),sample(b,'demo-B',4,90,{effort:'high'}))
console.log(JSON.stringify({a,b,runs},null,2))
