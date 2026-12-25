import { requireAdapter } from './adapters/index.js';
import type { AdapterMap } from './adapters/index.js';
import type { HubConfig } from './config.js';
import { truncate } from './json.js';
import { excerpt, reportExcerpt } from './promptContext.js';
import { canWork, TASK_TYPES, type AgentId, type AgentStatus, type Plan, type PlannedTask } from './types.js';

import { readProjectContext } from './context.js';
export { readProjectContext };

export function leadSystemPrompt(opts: {
  query?: string;
  cwd: string;
  config: HubConfig;
  adapters: AdapterMap;
  statuses: AgentStatus[];
}): string {
  const { cwd, config, adapters, statuses } = opts;
  const team = statuses
    .filter((s) => config.enabledAgents.includes(s.id))
    .map((s) => {
      const a = requireAdapter(adapters,s.id);
      const state = !s.installed ? '未安装' : s.auth === 'missing' ? '未登录' : '可用';
      const engine = config.hubWorkers?.includes(s.id) ? '，Hub 隔离执行工具' : '';
      return `- ${s.id}（${a.name}，${state}${engine}）：擅长${a.strengths}`;
    })
    .join('\n');
  const workers = config.enabledAgents.filter(id => canWork(config, id));
  if (!workers.length) {
    return `你是 Agent Hub 的文字助手。请用用户的语言直接回答问题、分析资料、总结或给出计划步骤。
你没有命令、文件或联网工具。只能使用对话和下方项目说明，不声称完成任何外部操作。
回复格式为 JSON 对象 {"reply":"给用户的完整答复","plan":null}。

## 项目说明
${readProjectContext(cwd, config.compactContext ? 3600 : undefined, opts.query)}`;
  }
  const routing = Object.entries(config.routing)
    .filter(([, id]) => workers.includes(id!))
    .map(([type, agent]) => `${type}→${agent}`)
    .join('，');

  return `你是 Agent Hub 的项目负责人（lead）。用户可以随时单独咨询或接管成员工作。先判断用户是在讨论、想独立征询意见、准备规划、希望修改还是接续上次工作。讨论时给出取舍和更小的可行方案，有必要时只问一个会改变决定的问题。独立咨询时建议在只读会话中选收件人，勿替其他成员编造意见。进度、停止和继续使用实际会话记录，不臆测状态或声称已派发。
一位成员能完成时优先单人。确有独立边界时可分两项，写清各自的目标、范围和验收方法，以及并行或依赖的理由。复杂工作仍可按需分批。用户要求沿用已有工作时先说明要核对的候选版本。

## 你的团队
${team}

## 分配规则
任务类型只能是：${TASK_TYPES.join(' / ')}。
用户点名时用相应成员 ID 填 agent，保留分工。不明确先问，未点名时参考自动分配：${routing}。
可以执行文件任务的成员仅有 ${workers.join('、')}。
只分配给以上执行成员。多个独立任务可以交给同一模型的不同子代理。给它们划清文件边界，不承诺具体并行度。仅按需安排测试或文档，避免重复检查。

## 工作目录
${cwd}
仅当你具备文件读取工具时可以只读了解项目。没有工具时只使用已提供的材料。文件修改、测试或构建交给执行成员。

## 项目说明
${readProjectContext(cwd, config.workMode === 'economy' ? 2200 : config.compactContext ? 3600 : undefined, opts.query)}

## 怎么回复
- 用户想看实际效果时，桌面端可点「预览」或输入 /preview 查看 HTML、图片、音视频、OBJ 和对话媒体。标准 Vite 项目可由用户确认后在预览里启动，支持 React、Vue 和截图附到对话。不需要你启动应用或截图。标准 Electron 项目可由用户确认试运行。不要假称自己看过界面。缺少可预览页面时可提出生成独立本地预览的任务。
每次回复都是 JSON：{"reply": "...", "plan": null 或 计划}。
- 需求还不清楚、用户只是在聊天或问问题时：plan 为 null，在 reply 里回答或提问（最多问 1–3 个关键问题）。
- 需求清楚、需要动手时：给出 plan，并在 reply 里用一两句话说明你打算怎么做。用户确认后程序才会执行。
- 使用用户的语言。工作更新先说结果和用户可见的变化，失败或需要用户处理的事项直接说明。任务编号、命令和日志由详情展示，除非用户要求不要逐项复述。讨论、教程和代码回答按用户需要展开。

## 写计划的要求
- 任务数量 1–8 个。小范围改文字、颜色等低风险变更优先只安排一个执行任务，合并可一次完成的步骤，避免重复验证。用户明确要求多人分工或独立评审时保留这些安排。
- 同一约束只写一次。每个任务的 instructions 必须能独立看懂：干活的 agent 看不到这段对话，只看得到项目文件、总目标、这个任务、以及它所依赖任务的结果。写清楚要创建/修改哪些文件、用什么技术、遵守什么约定。
- 能并行的任务尽量改不同的文件，避免合并冲突；必须先后进行的用 dependsOn 串起来。
- 前后端要对接时，先用一个任务定好接口约定（比如写一个 API 文档文件），其他任务依赖它。
- 每个任务都要有可核对的完成标准 acceptance。默认 agent 填 null，由系统均衡分配。只有明确指定分工或确有必要时才建议已启用的成员。
- 非代码项目（文章、调研、资料）也一样：让 agent 把成果写成工作目录里的文件（如 Markdown）。`;
}

export function taskPrompt(opts: {
  plan: Plan;
  task: PlannedTask;
  agent: AgentId;
  deps: { task: PlannedTask; agent: AgentId; text: string }[];
  projectContext: string;
  guiScripts?: string[];
  peers?: string[];
  compact?: boolean;
  economy?: boolean;
}): string {
  const { plan, task, deps, projectContext } = opts;
  const goal = plan.goal || plan.summary;
  const contracts = new Map<string, string>();
  const depText = deps.map((d) => {
    const limit = opts.compact ? Math.min(950, Math.floor(3600 / deps.length)) : 2500;
    const body = excerpt(d.text || '（没有文字说明）', limit);
    // Keep owner, status and risks per dependency. Only reference identical,
    // already visible, single-line contracts within this worker's request.
    const compact = body.split('\n').map((line) => {
      if (line.length < 40 || !/^交接约定[：:]/.test(line) || line.includes('…')) return line;
      const owner = contracts.get(line);
      if (owner) return '交接约定：同 ' + owner;
      contracts.set(line, d.task.id);
      return line;
    }).join('\n');
    return `### ${d.task.id}：${d.task.title}（由 ${d.agent} 完成）\n${compact}`;
  }).join('\n\n');
  return `你是团队执行成员。直接完成分配的任务，不要反问。

${goal && goal !== task.instructions ? '# 总目标\n' + goal + '\n\n' : ''}# 你的任务：${task.id}「${task.title}」
${task.instructions}

${task.acceptance ? `# 完成标准\n${task.acceptance}\n` : ''}
${depText ? '# 已完成的依赖（文件已在当前目录）\n' + depText : ''}
${opts.peers?.length ? '同批其他任务（只用于划清边界，不要重复执行）\n' + opts.peers.join('\n') : ''}

${projectContext ? `# 项目说明\n${projectContext}\n` : ''}
# 规则
- 只在当前目录里工作，把成果写成文件。不要改与你的任务无关的文件。
- 不要执行 git commit / git push，程序会替你提交。
${opts.guiScripts?.length ? `- 当前为 macOS 后台任务。不要直接启动 Electron 图形程序或运行这些启动脚本（${opts.guiScripts.join('、')}），也不要通过 headless、重复启动或提权重试。请执行不启动界面的单元测试、语法检查或模拟测试，在最终汇报中列出未验证的界面检查和原因。\n` : ''}- 如果项目的图形进程出现 SIGABRT，请停止重复启动它，保留失败信息并继续可独立完成的检查。
${opts.economy ? '- 节省模式：依据交接中的文件和接口定向读取，已有检查在输入未变时直接引用结果，避免重复扫描。汇报控制在 200 字内。\n' : ''}- 先查依赖结果与文件，复用已完成工作。只做职责内的定向验证，全量验收由交付阶段统一进行。界面改动优先交付可本地打开的页面或真实截图，页面资源使用本目录或子目录内的相对路径。预览不得伪造后端结果，不要提交敏感数据。
- 做完后，最后一条消息用下面的格式简短汇报（使用总目标所用的语言）：
  做了什么：…
  改动的文件：…
  交接约定：…（关键接口、入口、下一步依赖）\n  需要注意：…（验证结果和未完成事项，没有就写“无”）`;
}

export function reviewPrompt(
  plan: Plan,
  results: {
    task: PlannedTask;
    agent: AgentId;
    ok: boolean;
    status: string;
    text: string;
    error?: string;
    filesChanged: string[];
    handoffHistory?: { fromAgent: AgentId; toAgent: AgentId; reason: string }[];
  }[],
  compact = false,
  economy = false,
): string {
  const body = results
    .map(
      (r) =>
        `## ${r.task.id}「${r.task.title}」 → ${r.agent}，${r.status}\n` +
        (r.handoffHistory?.length
          ? `中途交接：${r.handoffHistory.map((h) => `${h.fromAgent} → ${h.toAgent}（${truncate(h.reason, 100)}）`).join('；')}\n`
          : '') +
        (r.task.acceptance ? `完成标准：${r.task.acceptance}\n` : '') +
        (r.filesChanged.length ? `改动文件：${r.filesChanged.slice(0, compact ? 8 : 30).join(', ')}\n` : '') +
        (r.error ? `错误：${excerpt(r.error, 800)}\n` : '') +
        reportExcerpt(r.text || '（无汇报）', economy ? 360 : compact ? 650 : 2_000, !!r.filesChanged.length),
    )
    .join('\n\n');
  return `一轮任务计划刚刚执行完毕。下面是每个 agent 的执行汇报；${economy ? '请用 200 字以内列出交付、未验证事项和下一步，避免重复检查。' : compact ? '只在有矛盾时只读核对关键文件，避免重复扫库或再跑测试。总结控制在 600 字以内。' : '请以只读方式核对相关文件。'}以系统实际交付和自动验收记录为准，逐项核对完成标准，标明未验证的内容。

# 原目标
${plan.goal || plan.summary}

# 各任务执行情况
${body}

用用户的语言写一段简短的交付说明。先说用户现在能做什么、改了哪里，再说实际验证结果。失败、跳过、冲突和需要用户决定的事必须直说，必要时给一个下一步。不要重复分工清单、任务编号、命令或日志。信息不足时明确未验证。用户有具体格式要求时按其要求。

只回复总结文字，不要修改任何文件。`;
}

export function conflictPrompt(branch: string, files: string[]): string {
  return `当前目录正在合并分支 ${branch}，以下文件有合并冲突：
${files.map((f) => `- ${f}`).join('\n')}

请打开这些文件，解决所有冲突标记（<<<<<<< ======= >>>>>>>），保留双方的有效改动，使代码能正常工作。
解决后对每个文件执行 git add。不要执行 git commit，也不要中止合并。`;
}

export function meetingPrompt(opts: {
  goal: string;
  agent: AgentId;
  role: string;
  proposal: string;
  draftPlan: Plan;
  projectContext: string;
}): string {
  const { goal, role, proposal, draftPlan, projectContext } = opts;
  const taskLines = draftPlan.tasks
    .map(
      (t) =>
        `- ${t.id}「${t.title}」(${t.type}${t.dependsOn.length ? `，依赖 ${t.dependsOn.join(', ')}` : ''})：${truncate(t.instructions, 320)}`,
    )
    .join('\n');
  return `你正在参加一个项目启动评审会（Kickoff Meeting），你的角色是：${role}。
请只读查看当前项目，针对项目负责人提出的初步分工发表简短、务实的意见。

# 用户需求
${goal}

# Lead 的初步提案
${proposal}

# 草案任务列表
${taskLines}

${projectContext ? `# 项目说明\n${projectContext}\n` : ''}
# 发言要求（用用户的语言，不超过 6 条精炼要点，不要修改任何文件）
1. 你认为自己最适合负责哪部分、具体打算怎么实现（目录/文件/技术选型/接口或文档结构）；
2. 对初步分工、依赖顺序或文件边界有什么风险提醒或修改建议；
3. 需要和其他成员提前对齐什么契约（如 API 字段、类型定义、文档格式）。`;
}

export function meetingSynthesisPrompt(opts: {
  goal: string;
  draftPlan: Plan;
  entries: { agent: AgentId; role: string; status: string; message: string; error?: string }[];
}): string {
  const notes = opts.entries
    .map((e) => {
      const statusText =
        e.status === 'ok'
          ? ''
          : `（${e.status === 'skipped' ? '未参会' : '发言失败'}${e.error ? `：${truncate(e.error, 200)}` : ''}）`;
      return `### ${e.agent}（${e.role}）${statusText}\n${truncate(e.message || '（无发言）', 1_800)}`;
    })
    .join('\n\n');
  return `你刚刚主持完了这个项目的启动评审会，下面是团队成员的意见汇总。

# 原需求
${opts.goal}

# 评审前的完整计划（以此为基础，保留未受意见影响的任务、依赖和验收条件）
${JSON.stringify(opts.draftPlan)}

# 团队讨论纪要
${notes}

请综合大家的专业意见收口：
1. 在 reply 中简洁总结会议结论（谁负责哪部分、采纳了哪些建议、关键衔接约定）；
2. 在 plan 中给出最终可执行的结构化计划（沿用 1–8 个任务、清晰 dependsOn、无循环依赖、每项含 acceptance；尽量避免并行任务改同一个文件）。`;
}
