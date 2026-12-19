# Agent Hub 规划

## 目标

一个只给自己用的多 Agent 协作平台：你只和 Lead（默认 Claude）对话，三位 AI agent 先开评审会对齐分工，再在独立 `git worktree` 中并行干活、自动合并；额度耗尽时自动交接接力；完成后由 Gemini（可配置）输出清晰总结。账号用各家官方 CLI 登录，支持命令行和 macOS 桌面端（Electron）。

## 关键设计决定

- **调用官方 CLI，不碰密码。** `claude -p`、`codex exec`、`agy -p` 均支持非交互模式与结构化输出，账号由各 CLI 自己保管。
- **仅自用。** 桌面端读取 Claude Code 已存凭证查询实时额度仅限自用；如未来分发给他人，需切换为正式 API key 模式。
- **核心与界面分离。** `src/core` 只产出事件（`HubEvent` / `MeetingEvent`），CLI 与 Electron 桌面端复用同一套核心逻辑。
- **技术栈：TypeScript + Node + Electron + React。** 直接复用 `src/core`，打包为本地 `/Applications/Agent Hub.app`。
- **git worktree 隔离与接力。** 并行任务各在独立副本里工作；中途额度耗尽时保留已有改动文件并交给下一模型继续；合并冲突交由 Claude 解决。
- **全栈均衡分工。** Claude、Codex、Gemini 都参与真实工程任务，不只限于单一文档/写作角色。

## 路线图

- [x] **阶段 0：验证** 三个适配器（参数、输出解析、免费登录状态检测），用假 CLI 测试。
- [x] **阶段 1：命令行 MVP** 对话 → 计划 → 确认 → 执行 → 总结；`doctor` / `login` / `install` / `new` / `config`。
- [x] **阶段 2：并行与合并** worktree 隔离、按依赖分批并行、自动合并、Claude 解决冲突、一键撤销。
- [x] **阶段 3：桌面 App（Electron + macOS 图标）**
  - 对话窗口 + 全员启动评审会卡片 + 可交互计划卡片
  - 任务看板（按批次 / 状态 / Agent）+ 4 步工作流指示 + 实时日志抽屉
  - 账号页：三家 CLI 安装/登录状态检测、一键唤起 Terminal 安装/登录、Ping 测试
  - 左侧项目列表与完整新建/导入弹窗（名称、本地目录、`PROJECT.md` 上下文）、`···` 操作菜单（编辑/配置/移除/移至废纸篓）及实时「工作中」状态
  - 历史运行记录与原始日志查看
  - 浅/深色双主题 + 浏览器 Demo Mock 预览 + 一键打包安装 `/Applications/Agent Hub.app`
- [x] **阶段 4（核心已完成）**
  - [x] 三家模型实时剩余额度面板（Claude / Codex / Gemini，带缓存与刷新）
  - [x] 对话框下方模型与思考强度（`effort`）选择器
  - [x] 额度/限流耗尽自动接力交接（Lead 对话、评审汇总、worker 中途保留文件接力、总结者回退）
  - [x] 聊天记录与 Lead 对话记忆按项目磁盘持久化
  - [x] 界面内修改路由规则、总结 Agent 与运行参数
  - [ ] 非额度类任务失败的可选自动重试
  - [ ] 运行中途让 Lead 动态调整计划
  - [ ] 根据历史成功率自动优化分配
- [ ] **阶段 5（可选）** 手机遥控（手机发指令，Mac 执行）、接入更多 agent、打包公证 `.dmg`。

## 已知风险

- **额度消耗**：三个 agent 并行与启动评审会都会消耗额度，默认并发 3 且「全员评审」可随时开关。
- **非公开额度接口**：Claude 实时额度依赖未公开的 `/api/oauth/usage` 与系统钥匙串授权，官方变更时会自动回退提示。
- **CLI 更新**：各家参数/输出格式可能变化，适配器只读取结构化输出并允许配置覆盖。
- **权限**：worker 默认限制在项目目录（Codex `workspace-write`、Antigravity `--sandbox`、Claude `acceptEdits`）。
- **合并冲突**：并行任务改同文件会冲突；评审会提示词会提前对齐文件边界，冲突时交由 Claude 解决，否则保留分支。
