// Independent scheduling control. The changed lines alone specify both policies.
const tasks = [
  ['A','red',5,''], ['B','blue',3,''], ['C','red',1,''], ['D','green',6,''],
  ['E','green',2,'AB'], ['F','blue',4,'B'], ['G','red',3,'CD'], ['H','blue',2,'EF'], ['I','green',1,'GH'],
] as const;
const hunk = (path:string, fn:string, oldValue:string, newValue:string) => ({
  path,text:['diff --git a/'+path+' b/'+path,'--- a/'+path,'+++ b/'+path,'@@ -1,4 +1,4 @@',
    ' export function '+fn+'() {','   // constant across one run','-  return '+oldValue+';','+  return '+newValue+';',' }'].join('\n')
});
export const files = [hunk('src/capacity.ts','slots','2','3'),hunk('src/lane.ts','onePerColor','false','true')];
export const question = [
  '验收并行任务调度的行为变化。对补丁前、后两种策略分别排程。初始时刻 0，slots() 为总并发上限，onePerColor() 为真时同色至多同时运行一项，否则同色不限。',
  '每个时刻先释放所有此时结束的任务，然后按输入顺序从头扫描，遇到依赖未完成或同色限制就跳过，能开工就立即开工，直到满员或扫描完。运行不抢占。所有依赖完成即可同一时刻开始。没有其他延迟、重试和限制。',
  '每行是任务、颜色、耗时、依赖任务字母串（- 为无）。只输出 JSON 对象，before、after 均为 A 到 I 的开始时刻，再追加所有任务结束时刻，每个数组共 10 个整数。不能使用工具或读取文件。缺资料用 null。',
  ...tasks.map(([id,color,duration,parents])=>[id,color,duration,parents||'-'].join(' ')),
].join('\n');
function simulate(capacity:number, exclusive:boolean) {
  const start=new Map<string,number>(), end=new Map<string,number>();
  for(let t=0;t<100 && start.size<tasks.length;t++){
    const running=tasks.filter(([id])=>(end.get(id)??0)>t);
    let n=running.length;
    const colors=new Set(running.map(r=>r[1]));
    for(const [id,color,duration,parents] of tasks) {
      if(n===capacity)break;
      if(start.has(id) || exclusive && colors.has(color) || [...parents].some(p=>(end.get(p)??Infinity)>t)) continue;
      start.set(id,t);end.set(id,t+duration);n++;colors.add(color);
    }
  }
  return [...tasks.map(([id])=>start.get(id)!), Math.max(...end.values())];
}
export const expected={before:simulate(2,false),after:simulate(3,true)};
export function grade(text:string){
  try {
    const value=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    return Object.entries(expected).reduce((score,[key,a])=>score+
       (Array.isArray(value[key]) && value[key].length===10 ? a.filter((v,i)=>value[key][i]===v).length : 0),0);
  } catch { return 0; }
}
