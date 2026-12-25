// Intent can only suppress work. A message alone never authorizes dispatch.
export function leadIntent(input: string) {
  const text = input.trim();
  if (
    /(?:只|先)(?:给我|帮我)?(?:要|出|写|做|拟|看|列|制定|提供)?(?:一下|一份|个)?\s*(?:计划|规划|方案)|(?:计划|方案).{0,12}(?:先不|暂不|先别)|\bplan(?:ning)? only\b/i.test(
      text,
    )
  )
    return 'plan';
  if (
    /先(?:聊|讨论|分析|看看|评估)|只(?:聊|讨论|分析|问|咨询)|(?:先别|先不|暂不)(?:开始|动手|执行|改|做|写|开发|派工|动)|不要(?:开始|动手|执行|修改代码|改代码|开发|派工)|\b(?:discuss only|just discuss|do not (?:implement|change files|edit files|execute))\b/i.test(
      text,
    )
  )
    return 'discuss';
  return 'normal';
}
