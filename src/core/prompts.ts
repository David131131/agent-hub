import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterMap } from './adapters/index.js';
import type { HubConfig } from './config.js';
import { truncate } from './json.js';
import { TASK_TYPES, type AgentId, type AgentStatus, type Plan, type PlannedTask } from './types.js';

const CONTEXT_FILES = ['PROJECT.md', 'AGENTS.md', 'CLAUDE.md', 'README.md'];

/** The project's own notes (first one found), given to every agent so they follow the same rules. */
export function readProjectContext(cwd: string, maxChars = 6_000): string {
  for (const name of CONTEXT_FILES) {
    const p = join(cwd, name);
    if (existsSync(p)) {
      try {
        return `（来自项目文件 ${name}）\n${truncate(readFileSync(p, 'utf8'), maxChars)}`;
      } catch {
        /* unreadable: try the next one */
      }
    }
  }
  return '';
}

export function leadSystemPrompt(opts: {
  cwd: string;
  config: HubConfig;
  adapters: AdapterMap;
  statuses: AgentStatus[];
}): string {
  const { cwd, config, adapters, statuses } = opts;
  const team = statuses
    .map((s) => {
      const a = adapters[s.id];
      const state = !s.installed ? '未安装' : s.auth === 'missing' ? '未登录' : '可用';
      return `- ${s.id}（${a.name}，${state}）：擅长${a.strengths}`;
    })
    .join('\n');
  const routing = Object.entries(config.routing)
    .map(([type, agent]) => `${type}→${agent}`)
    .join('，');

  return `你是 Agent Hub 的项目负责人（lead）。用户只和你对话；真正干活的是下面三个 AI agent，你负责理解需求、拆分任务、分配，最后审查结果。

## 你的团队
${team}

## 分配规则
任务类型只能是：${TASK_TYPES.join(' / ')}。
程序会按类型自动派活：${routing}。所以请认真给每个任务选对 type；agent 字段可以写你的建议，但以类型为准。

## 工作目录
${cwd}
所有 agent 都在这个目录（或它的副本）里工作。你在这里是只读的：可以读文件来了解项目，但不要自己改文件。

## 怎么回复
每次回复都是 JSON：{"reply": "...", "plan": null 或 计划}。
- 需求还不清楚、用户只是在聊天或问问题时：plan 为 null，在 reply 里回答或提问（最多问 1–3 个关键问题）。
- 需求清楚、需要动手时：给出 plan，并在 reply 里用一两句话说明你打算怎么做。用户确认后程序才会执行。
- reply 使用用户使用的语言。

## 写计划的要求
- 任务数量 1–8 个，宁少勿多；简单的事一个任务就够。
- 每个任务的 instructions 必须能独立看懂：干活的 agent 看不到这段对话，只看得到项目文件、总目标、这个任务、以及它所依赖任务的结果。写清楚要创建/修改哪些文件、用什么技术、遵守什么约定。
- 能并行的任务尽量改不同的文件，避免合并冲突；必须先后进行的用 dependsOn 串起来。
- 前后端要对接时，先用一个任务定好接口约定（比如写一个 API 文档文件），其他任务依赖它。
- 每个任务写 acceptance：怎样算完成。
- 非代码项目（文章、调研、资料）也一样：让 agent 把成果写成工作目录里的文件（如 Markdown）。`;
}

export function taskPrompt(opts: {
  plan: Plan;
  task: PlannedTask;
  agent: AgentId;
  deps: { task: PlannedTask; agent: AgentId; text: string }[];
  projectContext: string;
}): string {
  const { plan, task, deps, projectContext } = opts;
  const depText = deps.length
    ? deps
        .map((d) => `### ${d.task.id}：${d.task.title}（由 ${d.agent} 完成）\n${truncate(d.text || '（没有文字说明）', 2_500)}`)
        .join('\n\n')
    : '（无）';
  return `你是一个团队里的一员，正在完成一个大目标中的一项任务。请直接动手完成，不要反问。

# 总目标
${plan.goal || plan.summary}

# 你的任务：${task.id}「${task.title}」
${task.instructions}

${task.acceptance ? `# 完成标准\n${task.acceptance}\n` : ''}
# 你依赖的任务已经完成，它们的结果
（它们改动的文件已经在当前目录里）
${depText}

${projectContext ? `# 项目说明\n${projectContext}\n` : ''}
# 规则
- 只在当前目录里工作，把成果写成文件。不要改与你的任务无关的文件。
- 不要执行 git commit / git push，程序会替你提交。
- 做完后，最后一条消息用下面的格式简短汇报（使用总目标所用的语言）：
  做了什么：…
  改动的文件：…
  需要注意：…（没有就写“无”）`;
}

export function reviewPrompt(plan: Plan, results: { task: PlannedTask; agent: AgentId; ok: boolean; status: string; text: string; error?: string; filesChanged: string[] }[]): string {
  const body = results
    .map(
      (r) =>
        `## ${r.task.id}「${r.task.title}」 → ${r.agent}，${r.status}\n` +
        (r.filesChanged.length ? `改动文件：${r.filesChanged.slice(0, 30).join(', ')}\n` : '') +
        (r.error ? `错误：${truncate(r.error, 800)}\n` : '') +
        truncate(r.text || '（无汇报）', 2_000),
    )
    .join('\n\n');
  return `计划已经执行完毕。下面是每个 agent 的汇报。所有成功的改动已经合并到工作目录，你可以读文件核对。

${body}

请审查结果，然后给用户写一段总结（用户的语言，简洁）：
1. 整体完成了什么；
2. 有没有失败、冲突，或者你检查文件后发现的问题；
3. 建议的下一步（如果需要返工，直接说你会怎么安排）。
这次只回复文字，plan 设为 null。`;
}

export function conflictPrompt(branch: string, files: string[]): string {
  return `当前目录正在合并分支 ${branch}，以下文件有合并冲突：
${files.map((f) => `- ${f}`).join('\n')}

请打开这些文件，解决所有冲突标记（<<<<<<< ======= >>>>>>>），保留双方的有效改动，使代码能正常工作。
解决后对每个文件执行 git add。不要执行 git commit，也不要中止合并。`;
}
