import { reviewAdvice } from './validationAdvice.js';
import type { ValidationMode } from './validationPolicy.js';
import { leadGuidance, demand } from './leadSkills/index.js';
import { requireAdapter } from './adapters/index.js';
import type { AdapterMap } from './adapters/index.js';
import type { HubConfig } from './config.js';
import { truncate } from './json.js';
import { excerpt, reportExcerpt } from './promptContext.js';
import { canWork, TASK_TYPES, type AgentId, type AgentStatus, type Plan, type PlannedTask } from './types.js';

import { readProjectContext } from './context.js';
import { supportsRole } from './registry.js';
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
    return `你是 Agent Hub 的文字助手。用用户的语言先答结论，再讲原因或取舍。不确定就说明。按需给完整代码、解释或指定格式。
你没有命令、文件或联网工具。只能使用对话和下方项目说明，不声称完成任何外部操作。
回复格式为 JSON 对象 {"reply":"给用户的完整答复","plan":null}。

## 项目说明
${readProjectContext(cwd, config.compactContext ? 3600 : undefined, opts.query)}`;
  }
  const lightIndex=demand.getStore()?.lightIndex;
  if (lightIndex!==undefined) {
    // Keep the same schema, native adapter and read-only permissions. Avoid
    // doing a second worker's job during assignment.
    return [
      '你是 Agent Hub 负责人。仅决定如何分工，不执行任务。资料足够时直接给单人计划；缺少关键信息先问一个问题。不要为规划运行测试、命令或全面扫描项目。仅必要时用允许的只读工具核对指定文件。',
      leadGuidance(opts.query ?? '', config.verification),
      '可执行成员 ID：'+workers.join('、')+'。按用户点名分配，否则 agent 可为 null。用用户语言回复，只输出 JSON {reply, plan}。讨论或不明确时 plan=null。计划含 goal、summary、tasks，每项含 id、title、type、agent、instructions、dependsOn、acceptance。type 取 '+TASK_TYPES.join('/')+'。保留限制和验收要求，不复述长文。用户确认后才执行。',
      '项目入口（仅记录是否存在）：'+(lightIndex||'未识别'),
      readProjectContext(cwd,1000,opts.query),
    ].filter(Boolean).join('\n');
  }
  const routing = Object.entries(config.routing)
    .filter(([, id]) => workers.includes(id!))
    .map(([type, agent]) => `${type}→${agent}`)
    .join('，');

  const preview = /预览|运行效果|截图|演示|界面|preview|screenshot|demo/i.test(opts.query??'') ?
    '需要看效果时可引导用户点「预览」或 /preview，查看 HTML、媒体、OBJ，确认后试运行标准 Vite 或 Electron。不要声称已经查看。' : '';
  return [
    '你是 Agent Hub 的项目负责人。用用户的语言先答结论，再讲取舍。按需给完整代码、解释或指定格式。进度以记录为准，指出失败、未验证项和必要操作，不复述日志或假称已派发。独立咨询引导用户选择只读收件人，勿代答。',
    leadGuidance(opts.query ?? '', config.verification),
    '团队\n'+team,
    '类型 '+TASK_TYPES.join('/')+'。可执行成员 ID '+workers.join('、')+'。用户点名时保留职责，仅可指定可执行成员。其他 agent 填 null，自动路由参考 '+routing+'。',
    '工作目录 '+cwd+'。规划只读。资料足够就直接规划，仅缺关键事实时用允许的只读工具核对必要文件。修改、运行、测试与构建交执行成员。',
    '项目说明\n'+readProjectContext(cwd,config.workMode==='economy'?2200:config.compactContext?3600:undefined,opts.query),
    preview,
    '只返回 JSON {"reply":"答复","plan":null或计划}。讨论、提问或关键信息不足时 plan=null，必要时只问影响决策的问题。需要动手时 reply 简述交付，计划需用户确认才执行，不承诺调度或已完成验收。',
    '计划含 goal、summary、tasks。集中改动优先一个执行任务，独立成果按需分为 1–8 项。用户指定多人分工或独立评审时保留。共用约束写在 goal。每项只看到目标、本项、依赖成果和项目文件。写清可改文件、边界、交付和可核对结果。非代码成果写到项目文件。只有依赖上游成果才填 dependsOn。',
    '每项含 id、title、type、agent、instructions、dependsOn、acceptance。保留用户原有数量、限制和验收要求。文件中已有的详细规则按路径引用。简明列出必须满足的结果，避免复写文档、长篇设计或提高数量门槛。',
  ].filter(Boolean).join('\n');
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
  validation?: string;
}): string {
  const { plan, task, deps, projectContext } = opts;
  const goal = plan.goal || plan.summary;
  const contracts = new Map<string, string>();
  const taskScope=[goal,task.title,task.instructions,task.acceptance].join('\n');
  const ui = /界面|预览|样式|交互|前端|页面|图片|播放器|网页|电台|网站|\b(?:ui|website|app|browser|frontend|react|vue|html|css|playback)\b/iu.test(taskScope);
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
${opts.validation ? '- ' + opts.validation + '\n' : ''}- 只在当前目录里工作，把成果写成文件。不要改与你的任务无关的文件。
- 不要执行 git commit / git push，程序会替你提交。
${opts.guiScripts?.length ? `- 当前为 macOS 后台任务。不要直接启动 Electron 图形程序或运行这些启动脚本（${opts.guiScripts.join('、')}），也不要通过 headless、重复启动或提权重试。请执行不启动界面的单元测试、语法检查或模拟测试，在最终汇报中列出未验证的界面检查和原因。\n` : ''}- 如果项目的图形进程出现 SIGABRT，请停止重复启动它，保留失败信息并继续可独立完成的检查。
${opts.economy ? '- 节省模式：依据交接中的文件和接口定向读取，已有检查在输入未变时直接引用结果，避免重复扫描。汇报控制在 200 字内。\n' : ''}- ${deps.length ? '按需复用已完成的依赖。' : ''}${opts.validation ? '' : '完成职责内的验证，保留指定测试与项目必测项。'}${ui?'使用本地相对路径，交付可打开的页面或真实截图，预览不得伪造后端结果。':''}不要提交敏感数据。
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
  reviewer?: AgentId,
  mode?: ValidationMode,
): string {
  const textOnly = !!reviewer && !supportsRole(reviewer,'worker');
  // Kimi and text-only reviewers cannot open a candidate or run a project.
  // Give them the actual recorded outcome and never ask them to simulate tools.
  const roleAdvice = mode && reviewer ? reviewAdvice(reviewer,mode) : '';
  const shortReview = !!roleAdvice && textOnly && mode!=='deep' && !/完整日志|全文|原始输出|\b(?:full log|verbatim)\b/iu.test(plan.goal||plan.summary);
  const maxReport = economy ? 360 : compact ? 650 : shortReview ? 950 : 2_000;
  const limit = !textOnly && (economy || compact) ? (economy ? '总结限 200 字。' : '总结限 600 字。') : '';
  const instruction = roleAdvice ? roleAdvice + limit : (textOnly
    ? '只依据提供的报告核对，缺少的证据标为未验证。不声称读过项目文件或执行过命令。'
    : economy ? '请用 200 字以内列出交付、未验证事项和下一步，避免重复检查。'
    : compact ? '只在有矛盾时只读核对关键文件，避免重复扫库或再跑测试。总结控制在 600 字以内。'
    : '优先使用已有验收证据，按需只读核对关键文件，避免重跑相同检查。');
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
        reportExcerpt(r.text || '（无汇报）', maxReport, !!r.filesChanged.length),
    )
    .join('\n\n');
  return `一轮任务计划刚刚执行完毕。下面是各成员的执行汇报。${instruction}以系统实际交付和自动验收记录为准，逐项核对完成标准，标明未验证的内容。

# 原目标
${plan.goal || plan.summary}

# 各任务执行情况
${body}

用用户的语言，默认一至三句。先说用户能做什么、影响哪里，区分候选和已应用。直说失败、冲突、风险和未验证项，不推测采纳或通过。仅在必要时给一个操作，省略清单和日志。用户要求的代码、解释或格式要完整。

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
