import type { TokenUsage, UsageRecord } from '../../../../src/core/usage.js';

export const alertLimit=1_000_000_000;
export function validAlert(value:number) {
  return Number.isSafeInteger(value) && value>=0 && value<=alertLimit;
}
export function alertLabel(amount?:number) {
  return amount ? amount.toLocaleString('zh-CN') + ' Token 提醒' : 'Token 提醒关闭';
}
export const alertNote='按本次委托所有成员已报告的 Token 合计。达到提醒值后，后续每次可控派发前确认。已发出的调用仍会消耗额度，单轮无法硬性封顶。';

export function hasDetails(row:UsageRecord) {
  const d=row.tokenUsage;
  return !!d && [d.input,d.output,d.cacheRead,d.cacheWrite,d.reasoning].some(n=>n!==undefined);
}

export function usageDetails(d?:TokenUsage) {
  const nested=(included:boolean|undefined,parent:string)=>
    included===undefined ? '与'+parent+'的包含关系未报告' : (included?'已计入':'未计入')+parent;
  return [
    {name:'输入',amount:d?.input},
    {name:'缓存读取',amount:d?.cacheRead,note:d?.cacheRead!=null ? nested(d.cacheInInput,'输入') : undefined},
    {name:'缓存写入',amount:d?.cacheWrite},
    {name:'输出',amount:d?.output},
    {name:'推理',amount:d?.reasoning,note:d?.reasoning!=null ? nested(d.reasoningInOutput,'输出') : undefined},
  ];
}
