# Agent Hub

你只和 Claude 对话。Claude 听懂需求后拆成任务，按类型分给三个 AI agent 同时干活，最后审查结果、向你汇报。

| 任务类型 | 默认交给 |
|---|---|
| 后端、API、数据库、脚本、测试、部署、数据处理 | **Codex** |
| 前端、UI、视觉设计、交互、其它综合任务 | **Claude Code** |
| 写作、文案、文档、翻译、调研 | **Gemini**（通过 Antigravity CLI） |

分配规则可以随时改（见下面的“配置”）。

> 当前版本：v0.1，命令行版。桌面 App 在路线图里，见 [docs/PLAN.md](docs/PLAN.md)。

## 它怎么用你的账号

Agent Hub **不保存任何账号密码或令牌**。它调用三家官方的命令行工具，账号由各工具自己登录、自己保管：

- Claude Code → `claude`（用你的 Claude 账号登录）
- Codex → `codex`（用你的 ChatGPT 账号登录）
- Antigravity CLI → `agy`（用你的 Google 账号登录）

所以用的永远是各家最新的模型和你自己的额度。注意：Claude 的脚本化调用（`claude -p`）走的是 Claude 订阅里单独的 Agent SDK 额度，不占你平时聊天的那份。

## 在 Mac 上安装

需要 Node.js 20 或更新版本（没有的话：`brew install node`）。

```bash
git clone https://github.com/David131131/agent-hub.git
cd agent-hub
npm install
npm run build
npm link          # 之后在任何目录都能直接用 agent-hub 命令
```

然后把三个 agent 装好、登录好：

```bash
agent-hub doctor            # 看哪个没装、没登录
agent-hub install codex     # 安装缺的（会先告诉你要运行什么命令）
agent-hub login codex       # 打开官方登录流程
agent-hub doctor --ping     # 给每个 agent 发一个很小的测试请求，确认真的能用
```

## 开始使用

```bash
agent-hub new 我的网站      # 新建项目文件夹（自带 git，agent 可以并行）
cd ~/AgentHub/projects/我的网站
agent-hub                   # 进入对话
```

对话里直接说你想做什么。需求不清楚时 Claude 会先问你；清楚了它会给出计划，例如：

```
📋 计划：后端 API + 前端页面 + 自我介绍文案
  api  [codex]  写 /api/profile 接口 (backend)
  bio  [gemini] 写自我介绍 (writing)
  page [claude] 做首页 (frontend)  ← 依赖 api, bio
执行这个计划吗？[y 执行 / n 取消 / 或直接输入修改意见]
```

输入 `y` 就开始执行；直接打字提意见，Claude 会改计划。执行时按 Ctrl+C 可以停止所有 agent。

其它用法：

```bash
agent-hub run "给这个项目加登录功能"     # 一次性：出计划 → 确认 → 执行
agent-hub plan "把 README 翻译成英文"    # 只看计划，不执行
agent-hub chat -v                        # 实时看 agent 的原始输出
agent-hub -d ~/某个文件夹                # 在指定目录工作
```

对话里的命令：`/status` 看 agent 状态，`/cost` 看 lead 对话花费，`/exit` 退出。

## 它是怎么工作的

1. **Claude（lead）** 以只读方式查看你的项目，和你对话，输出结构化的计划（任务、类型、依赖、完成标准）。
2. **路由**：按任务类型查表决定交给谁；某个 agent 没装或没登录时，自动改派给下一个可用的。
3. **并行与隔离**：如果项目是 git 仓库且没有未提交的改动，每个任务在自己的 git worktree（独立副本）里做，互不干扰。没有依赖关系的任务同时跑。
4. **合并**：每批任务完成后逐个合并回项目。遇到冲突时让 Claude 解决；解决不了就保留那个分支，告诉你手动处理。
5. **审查**：全部完成后，Claude 读取结果和文件，给你写总结和下一步建议。

每次运行开始前会记下当前提交，结束时告诉你一条 `git reset --hard <提交>`，可以一键撤销整次运行。

不是 git 仓库的文件夹也能用，只是任务会在原目录里依次执行，不并行。

每次运行的完整记录（计划、每个 agent 收到的提示和输出、审查）都在 `~/.agent-hub/runs/` 下。

## 配置

```bash
agent-hub config --init     # 生成 ~/.agent-hub/config.json，里面列出所有默认值
```

常改的几项：

- `routing`：任务类型 → agent，比如想让 Claude 也写文案，把 `"writing"` 改成 `"claude"`。
- `concurrency`：最多同时跑几个任务（默认 3）。
- `taskTimeoutMinutes`：单个任务超时（默认 30 分钟）。
- `agents.claude.model` / `agents.codex.model` / `agents.gemini.model`：指定模型；不写就用各工具的默认（通常是最新的）。
- `agents.claude.workerPermissionMode`：默认 `acceptEdits`（能改文件，其它 shell 命令会被拒绝）。想让 Claude 能跑 `npm install` 之类的命令，可以改成 `auto`，或在 `agents.claude.allowedTools` 里加 `"Bash(npm *)"`。
- `agents.codex.workerSandbox`：默认 `workspace-write`（只能改项目目录）。
- `agents.gemini.workerArgs`：默认 `["--sandbox", "--dangerously-skip-permissions"]`，在沙盒里自动批准它的操作。

某个项目想用不同的设置，在项目根目录放一个 `.agent-hub.json`，写法相同，只写要改的项。

在项目里放一个 `PROJECT.md`（`agent-hub new` 会自动创建），写清楚目标、技术栈和约定。每个 agent 都会收到它，保证大家遵守同一套规则。

## 桌面端 UI（Electron）

桌面端位于 [desktop/](desktop/) 目录，通过 Electron IPC 直接复用 `src/core`（无需单独启动后端），同时支持浏览器预览/Mock 模式和浅/深色双主题切换：

```bash
npm run desktop:install   # 首次安装桌面端依赖（React + Vite + Tailwind + Electron）
npm run desktop:dev       # 启动 Electron 桌面应用（连接本机 CLI 与 ~/.agent-hub）
npm run desktop:web       # 仅启动浏览器预览（自动启用 Demo Mock 模式）
npm run desktop:build        # 类型检查并构建渲染层与 Electron 主进程
npm run desktop:install-app  # 打包安装 Agent Hub.app 到 /Applications 并创建桌面快捷入口
```

快捷键：`⌘1` 对话与计划 · `⌘2` 任务看板 · `⌘3` 项目与历史 · `⌘4` 账号与工具 · `⌘5` 路由与配置。

桌面端左下角显示 Claude、Gemini 和 Codex 的剩余额度。用 ChatGPT 登录 Codex CLI 后，Agent Hub 通过 `codex app-server` 查询可用的额度窗口（如 5 小时和每周）。悬停在进度条上可查看重置时间。面板每分钟和窗口重新获得焦点时自动刷新，也可点击刷新按钮。

## 开发

```bash
npm run dev -- doctor       # 不用 build，直接跑源码
npm test                    # 测试（用假的 CLI，不消耗任何额度）
npm run typecheck
```

代码结构：

```
src/core/          核心逻辑，CLI 和以后的桌面 App 共用
  adapters/        每个 agent 一个适配器：claude.ts / codex.ts / gemini.ts
  lead.ts          和 Claude（lead）的对话
  plan.ts          计划的格式、校验、分批
  router.ts        任务 → agent 的分配
  executor.ts      执行：worktree 隔离、并行、合并、冲突处理
  hub.ts           把上面串起来的入口
src/cli/           命令行界面
test/              测试
```
