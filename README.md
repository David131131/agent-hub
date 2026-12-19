# Agent Hub

你只和 Lead（默认 **Claude**）对话。需求清楚后，三个 AI agent 会先开一个简短的只读**项目启动评审会**对齐分工与接口，再按任务类型在独立的 `git worktree` 中并行开发、自动合并；遇到额度耗尽自动保留现场并交接给下一个可用模型接力；全部完成后由 **Gemini**（可配置）输出「做了什么 / 还没做什么」的结构化工作总结。

| 任务类型 | 默认交给 | 补充说明 |
|---|---|---|
| 后端 (`backend`)、运维 (`devops`)、测试 (`testing`) | **Codex** | OpenAI Codex CLI (`codex`) |
| 前端 (`frontend`)、设计 (`design`)、综合 (`general`) | **Claude Code** | Anthropic Claude CLI (`claude`)，默认 Lead |
| 数据 (`data`)、写作 (`writing`)、调研 (`research`)、执行总结 | **Gemini** | Antigravity CLI (`agy`)，可承担全栈开发、脚本、调研与总结，不限于文字工作 |

分配规则、负责总结的 Agent、模型与思考强度都可以在桌面端或配置文件里随时修改。

> 当前版本：**v0.1**（命令行 CLI + macOS Electron 桌面端）。规划见 [docs/PLAN.md](docs/PLAN.md)。

---

## 桌面端（macOS Electron，推荐）

桌面端位于 [desktop/](desktop/) 目录，通过 Electron IPC 直接复用 `src/core`（无需另起后端），内置 macOS 应用图标、浅/深色双主题与浏览器 Demo Mock 模式。

### 启动与安装

需要 Node.js 20+（安装好三个官方 CLI 并分别登录）。

```bash
npm install                   # 安装根目录核心/CLI 依赖
npm run desktop:install       # 首次安装桌面端依赖（React + Vite + Tailwind + Electron）
npm run desktop:dev           # 开发模式启动 Electron（直连本机 CLI 与 ~/.agent-hub）
npm run desktop:web           # 浏览器预览模式（自动启用 Mock 数据）
npm run desktop:build         # 类型检查并构建渲染层与 Electron 主进程
npm run desktop:install-app   # 打包安装 Agent Hub.app 到 /Applications 并创建桌面快捷入口
```

> 快捷键：`⌘1` 对话与计划 · `⌘2` 任务看板 · `⌘3` 项目与历史 · `⌘4` 账号与工具 · `⌘5` 路由与配置。

### 桌面端主要功能

- **左侧项目管理与状态**：竖排展示全部项目，支持 `+` 新建或导入本地仓库（可填项目名、目录、`PROJECT.md` 上下文及自动初始化 Git）；每个项目右侧 `···` 菜单提供重命名/编辑上下文、打开项目配置、Finder 打开、复制路径、从列表移除、移至废纸篓；运行中会同步显示 `思考中` / `讨论中` / `工作中` 状态。
- **全员启动评审会（Kickoff Meeting）**：发送明确需求后，Claude 先提出草案，Codex 与 Gemini 并行以只读方式参与评审，提出分工、实现路径与文件边界风险，最后由 Claude 汇总输出可执行计划卡片（可在输入框下方切换「全员评审」开关）。
- **模型与思考强度选择器**：对话框下方直接选择 Claude / Codex / Gemini 各自调用的模型与推理等级（`effort`），支持动态读取 `agy models` 与 `~/.codex/config.toml` 默认模型，也可填写自定义模型 ID；切换时保留当前对话上下文。
- **任务看板与实时日志**：按批次 / 状态 / Agent 三种视图切换，顶部提供 4 步工作流指示（需求讨论 → 并行执行 → 自动合并 → Gemini 总结）与一键复制 `git reset --hard <sha>` 撤销命令；点击任务弹出实时日志抽屉查看输出、改动文件、保留分支与额度接力记录。
- **左下角实时剩余额度**：展示三家订阅的 `5h` 与 `周` 剩余百分比与重置时间（带 45s 缓存，每分钟可见时与窗口聚焦时自动刷新，支持手动强制刷新）。
- **聊天记忆持久化**：每个项目的聊天记录、评审纪要、计划/看板状态及 Lead 会话记忆（`sessionId`、`activeAgent`、`history`）均保存在 `~/.agent-hub/workspaces/`，重启 App 后自动恢复。
- **账号与配置页**：检测三家 CLI 安装/登录状态，提供一键唤起 Terminal 安装/登录、Ping 测试与 `PATH` 诊断；配置页支持全局 `~/.agent-hub/config.json` 与项目 `.agent-hub.json` 覆盖切换、9 类任务路由矩阵、降级顺序、总结 Agent、模型/思考强度/沙盒参数及 JSON 编辑。

---

## 账号与额度说明

Agent Hub **不保存账号密码**：

- **Claude Code** → `claude`（Claude 账号，`claude auth status` 检测登录、`claude auth login` 登录；脚本化调用 `claude -p` 消耗订阅额度，界面展示的折算值仅为 CLI 返回的 API 等价参考）
- **Codex** → `codex`（ChatGPT 账号，`codex login status` 检测、`codex login` 登录；实时额度通过 `codex app-server` 查询）
- **Antigravity CLI** → `agy`（Google 账号，`agy usage --json` 免费检测登录并读取实时额度）

> 桌面端读取 Claude 实时额度时，会只读访问 Claude Code 已存储在系统钥匙串（`Claude Code-credentials`）或 `~/.claude/.credentials.json` 中的 OAuth 令牌以查询 `api.anthropic.com/api/oauth/usage`，**不会刷新或回写令牌**。首次打开重新签名的 App 时若 macOS 弹出钥匙串授权提示，点「允许 / 始终允许」即可。

---

## 命令行版（CLI）

```bash
npm run build
npm link                      # 之后在任何目录都能直接用 agent-hub 命令
```

常用命令：

```bash
agent-hub doctor              # 检查三个 agent 安装与登录状态
agent-hub doctor --ping       # 发一个极小测试请求确认真实可用（消耗少量额度）
agent-hub install codex       # 安装缺失的 CLI（会先提示将执行的命令）
agent-hub login codex         # 打开官方登录流程

agent-hub new 我的网站         # 新建自带 git 与 PROJECT.md 的项目文件夹
cd ~/AgentHub/projects/我的网站
agent-hub                     # 进入对话（/status 查看状态、/cost 查看折算、/exit 退出）

agent-hub run "给项目加登录"   # 一次性：出计划 → 确认 → 执行 → 总结
agent-hub plan "补充文档测试"  # 只看计划，不执行
agent-hub chat -v             # 实时显示 agent 原始输出
agent-hub -d ~/某个文件夹      # 在指定目录工作
```

---

## 工作原理

1. **对话与评审会**：Lead（默认 Claude）以只读方式了解项目；需求清楚时输出计划草案，开启「全员评审」后由 Codex、Gemini 并行只读审阅并汇总出最终计划。
2. **均衡路由**：按任务类型查表分派，某个 agent 不可用时自动按 `fallbackOrder` 改派。
3. **并行与隔离**：干净 Git 仓库下每个任务在独立 `git worktree` 中执行（无依赖任务并行），非 Git 或脏工作区自动降级为原目录串行。
4. **额度耗尽自动接力**：无论在 Lead 对话、评审汇总、任务执行中途还是最终总结阶段，一旦检测到额度/速率限制错误，会自动保留当前目录/worktree 中的已有文件与上下文，交接给下一个可用模型继续完成。
5. **合并与总结**：每批完成后逐个合并（冲突先交由 Claude 解决，无法解决则保留分支）；全部结束后由总结 Agent（默认 Gemini）核对结果并输出「做了什么 / 分工与改动 / 还没做什么 / 建议下一步」。

每次运行记录（计划、提示、原始日志、交接记录、总结报告）保存在 `~/.agent-hub/runs/` 下，并记录起始提交以便 `git reset --hard <sha>` 一键撤销。

---

## 配置

```bash
agent-hub config --init       # 生成 ~/.agent-hub/config.json（包含全部默认值）
```

常用配置项（项目根目录放 `.agent-hub.json` 可只覆盖个别字段）：

- `reviewer`：执行后总结的 Agent（默认 `"gemini"`）
- `routing`：任务类型 → agent 映射
- `fallbackOrder`：不可用或额度耗尽时的接力顺序（默认 `["claude", "codex", "gemini"]`）
- `concurrency`：最大并发任务数（默认 `3`）
- `taskTimeoutMinutes`：单个任务超时分钟数（默认 `30`）
- `trustLeadAgentChoice`：是否优先采纳 Lead 的选人建议（默认 `false`）
- `agents.<id>.model` / `agents.<id>.effort`：指定模型与思考强度；留空则跟随各 CLI 默认值
- `agents.claude.workerPermissionMode` / `allowedTools`：Claude worker 权限控制（默认 `"acceptEdits"`）
- `agents.codex.workerSandbox`：Codex 沙盒模式（默认 `"workspace-write"`）
- `agents.gemini.workerArgs`：Antigravity worker 参数（默认 `["--sandbox", "--dangerously-skip-permissions"]`）

在项目根目录放置 `PROJECT.md`（新建/编辑项目时自动写入），所有 agent 都会收到它以遵守同一套约定。

---

## 开发与目录结构

```bash
npm run dev -- doctor         # 直接运行 CLI 源码
npm run typecheck             # 根目录类型检查
npm run build                 # 编译 src/ → dist/
npm test                      # 运行全部单元测试（使用假 CLI，不消耗额度）
npm run desktop:build         # 桌面端类型检查 + Vite 构建 + Electron 打包
```

```text
src/
  core/                       核心逻辑（CLI 与桌面端共用）
    adapters/                 claude.ts / codex.ts / gemini.ts
    config.ts                 配置校验与加载（全局 ← 项目覆盖）
    lead.ts                   Lead 会话、对话记忆与额度交接
    meeting.ts                项目启动评审会编排
    plan.ts                   计划 Schema 校验与批次划分
    router.ts                 任务路由与可用性回退
    quota.ts                  额度/限流错误识别与接力提示词
    executor.ts               worktree 隔离、并行执行、自动接力与合并
    hub.ts                    对外统一入口
  cli/                        命令行界面
desktop/
  electron/                   Electron 主进程、preload 与本地服务
    claudeUsage.ts            Claude 实时额度读取
    codexUsage.ts             Codex app-server 实时额度读取
    quota.ts                  三家额度汇总与缓存
    models.ts                 动态模型与思考强度列表
    projects.ts               项目管理、标签、隐藏与安全移至废纸篓
    workspaces.ts             按项目持久化聊天记忆与看板状态
    runs.ts / settings.ts     历史运行记录与配置读写
  src/                        React 19 + Vite + Tailwind v4 渲染层
  build/                      macOS 应用图标（icon.icns / icon.png）
  scripts/                    Electron 开发、打包与本地安装脚本
test/                         单元测试（含 adapters / plan / executor / meeting / handoff / codexUsage）
```
