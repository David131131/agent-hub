/** Only suppress work. A message alone can never authorize a dispatch. */
export function leadIntent(input: string) {
  const text = input.trim();
  if (
    /只(?:出|做|要)|先(?:出|做|写|给|列|拟)|规划|方案|计划|\bplan(?:ning)?\b/i.test(text) &&
    /(?:只|先).{0,8}(?:计划|规划|方案)|(?:计划|方案).{0,12}(?:先不|暂不|先别)|\bplan(?:ning)? only\b/i.test(text)
  )
    return 'plan';
  if (
    /先(?:聊|讨论|分析|看看|评估)|只(?:聊|讨论|分析|问|咨询)|(?:先别|先不|暂不|不要)(?:开始|动手|执行|改|做|写|开发|派工|动)|\b(?:discuss only|just discuss|do not (?:implement|change|edit|execute))\b/i.test(
      text,
    )
  )
    return 'discuss';
  return 'normal';
}
