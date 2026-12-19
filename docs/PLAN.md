# Agent Hub 规划

## 目标

一个只给自己用的平台：我只和 Claude 对话，Claude 把任务按类型分给 Claude Code、Codex、Gemini（Antigravity）同时工作。账号用各家官方 CLI 登录，始终用最新模型，不需要在终端做复杂操作，最终做成 Mac App。项目类型不限：代码、写作、调研都要能做。

## 关键设计决定

- **调用官方 CLI，不碰凭证。** `claude -p`、`codex exec`、`agy -p` 都支持非交互模式和结构化输出。账号由各 CLI 自己保管，Agent Hub 只负责调用。
- **只自用。** Anthropic 不允许第三方产品提供 claude.ai 登录。自用没问题；如果将来要给别人用，Claude 部分要换成 API key。
- **核心与界面分离。** `src/core` 只产出事件（`HubEvent`），CLI 和以后的桌面 App 都只是渲染这些事件。
- **技术栈：TypeScript + Node。** 桌面 App 用 Electron，可以直接复用 `src/core`，不需要再写一套 Rust 后端。
- **用 git worktree 隔离并行任务。** 每个 agent 在独立副本里工作，完成后合并；有冲突由 Claude 解决。
- **lead 只读。** Claude 作为负责人时用 `--permission-mode dontAsk`：能读项目，不能改。

## 路线图

- [x] **阶段 0：验证** 三个适配器（参数、输出解析、登录检测），用假 CLI 测试。
- [x] **阶段 1：命令行 MVP** 对话 → 计划 → 确认 → 执行 → 审查；`doctor` / `login` / `install` / `new` / `config`。
- [x] **阶段 2：并行与合并** worktree 隔离、按依赖分批并行、自动合并、Claude 解决冲突、一键撤销。
- [ ] **阶段 1.5：在真机上跑通** 在 Mac 上装好三个 CLI，用真实账号跑几个项目，根据实际输出调整提示词和参数。
- [ ] **阶段 3：桌面 App（Electron）**
  - 聊天窗口（和 lead 对话，计划卡片上点“执行/修改”）
  - 任务看板：每个任务的状态、负责的 agent、实时输出
  - 账号页：三个 agent 的安装/登录状态，一键安装、一键登录
  - 项目列表：新建、打开、历史运行记录
- [ ] **阶段 4：好用**
  - 用量与花费显示（Claude 的 `total_cost_usd`，Antigravity 的 `usage`）
  - 任务失败自动重试 / 换 agent 重试
  - 在界面里改分配规则
  - 运行中途让 lead 调整计划
  - 根据历史成功率自动优化分配
- [ ] **阶段 5（可选）** 手机遥控（手机发指令，Mac 执行）、接入更多 agent。

## 已知风险

- **额度消耗**：三个 agent 并行很费额度。默认并发 3，可调。
- **CLI 更新**：各家输出格式可能变。适配器只读官方的 JSON 输出；参数都可以在配置里覆盖。
- **权限**：agent 能改文件、跑命令。默认限制在项目目录（Codex `workspace-write`、Antigravity `--sandbox`、Claude `acceptEdits`）。
- **合并冲突**：并行任务改同一个文件会冲突。lead 的提示词要求尽量拆成改不同文件的任务；冲突时 Claude 解决，解决不了保留分支。
