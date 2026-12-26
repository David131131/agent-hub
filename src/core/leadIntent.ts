// Intent can only suppress work. A message alone never authorizes dispatch.
const planOnly = [
  /(?:只|先)(?:给我|帮我)?(?:要|出|写|做|拟|看|列|制定|提供)?(?:一下|一份|一个|个)?\s*(?:计划|规划|方案)/,
  /(?:计划|规划|方案).{0,14}(?:先不|暂不|先别|别开工)/,
  /\b(?:plan(?:ning)? only|just (?:a )?plan|(?:give|draft|write|show|outline) (?:me )?(?:a |the )?plan(?: first)?)\b/i,
];
const discussion = [
  /先(?:跟我|和我|一起)?(?:聊|讨论|分析|看看|评估)|只(?:聊|讨论|分析|问|咨询)|(?:只|先)(?:给建议|提建议|谈谈|做分析|做评估)/,
  /(?:先别|先不|暂不|不要)(?:开始|动手|执行|修改代码|改代码|开发|派工)|(?:先别|先不|暂不)(?:改|做|写|动)/,
  /(?:先|暂时|现在)?(?:别|不|不要)(?:急着|直接|马上|开始)?(?:开工|动工|干活|动手|写代码|改代码|改动|改文件|派发|调用工具)(?=$|[了吧啊，,；;。！!？?\s])/,
  /\b(?:do not|don['’]t|hold off on|no) (?:start(?: on)? |make |any )?(?:work|coding|implementation|code changes?|editing|implementing|writing code|making changes|changing files|implement|change files|edit files|execute)\b/i,
  /\b(?:(?:just|only) (?:discuss|analy[sz]e|review|explain|brainstorm)|(?:talk|think) (?:it|this) through|discuss only)\b/i,
];

export function leadIntent(input: string) {
  const text = input.trim();
  if (planOnly.some((pattern) => pattern.test(text))) return 'plan';
  if (discussion.some((pattern) => pattern.test(text))) return 'discuss';
  return 'normal';
}

// Only self-contained status questions can be answered by a local lookup.
// Never swallow a second instruction, code sample or request to continue.
export function progressQuery(input: string) {
  const text = input
    .trim()
    .replace(/[？?。！!.]+$/u, '')
    .trim();
  if (text.length > 64) return false;
  return (
    /^(?:\/progress|(?:现在|目前|当前)?(?:的)?(?:任务|项目|工作|开发|执行|协调)?(?:进度(?:如何|怎么样|怎样|到哪了)?|做到哪(?:一步)?了|卡在哪(?:里)?了|为什么卡住了|需要我做什么))$/u.test(
      text,
    ) ||
    /^(?:\/status|(?:show (?:me )?(?:the )?)?(?:(?:current|task|project) )?(?:progress|status)(?: update)?|how(?:'s| is) (?:it|the task|the work) going|what(?:'s| is) (?:the )?(?:status|progress|blocking (?:it|you)))$/i.test(
      text,
    )
  );
}
