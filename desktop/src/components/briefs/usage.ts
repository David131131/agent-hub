import { tr, language } from '../../i18n/index.js';
import type { TokenUsage, UsageRecord } from '../../../../src/core/usage.js';

export const alertLimit=1_000_000_000;
export function validAlert(value:number) {
  return Number.isSafeInteger(value) && value>=0 && value<=alertLimit;
}
export function alertLabel(amount?:number) {
  return amount ? amount.toLocaleString(language()) + tr(" Token 提醒") : tr("Token 提醒关闭");
}
export const alertNote='按本次委托所有成员已报告的 Token 合计。达到提醒值后，后续每次可控派发前确认。已发出的调用仍会消耗额度，单轮无法硬性封顶。';

export function hasDetails(row:UsageRecord) {
  const d=row.tokenUsage;
  return !!d && [d.input,d.output,d.cacheRead,d.cacheWrite,d.reasoning].some(n=>n!==undefined);
}

export function usageDetails(d?:TokenUsage) {
  const nested=(included:boolean|undefined,parent:string)=>
    included===undefined ? tr("与")+parent+tr("的包含关系未报告") : (included?tr("已计入"):tr("未计入"))+parent;
  return [
    {name:tr("输入"),amount:d?.input},
    {name:tr("缓存读取"),amount:d?.cacheRead,note:d?.cacheRead!=null ? nested(d.cacheInInput,tr("输入")) : undefined},
    {name:tr("缓存写入"),amount:d?.cacheWrite},
    {name:tr("输出"),amount:d?.output},
    {name:tr("推理"),amount:d?.reasoning,note:d?.reasoning!=null ? nested(d.reasoningInOutput,tr("输出")) : undefined},
  ];
}
