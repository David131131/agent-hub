# 原生工作会话与独立咨询

## v0.8.5 单成员工作

**Codex 工作会话可以按原生线程 ID 继续同一候选上的工作。** 独立咨询、Lead 和普通执行仍走原入口。只在主进程明确调用 [runNativeTurn](../src/core/workSessions/native/index.ts) 时启用这条续接路径。

| 成员 | 本轮续接方式 | 证据和限制 |
| --- | --- | --- |
| Codex | 首轮执行 `exec --json`，后续使用 `exec … resume <UUID> -- <prompt>`。核对 `thread.started` 和 `turn.completed` | 本机 0.179.0 实际验证，模型端为回环模拟。拒绝线程名、前缀、`--last`、重复或冲突的 ID |
| Claude Code | 原生 `--resume <UUID>`，核对 `session_id` | 已验证 CLI 帮助和模拟进程的双轮参数、权限与回执。未验证真实账号 |
| Gemini / Antigravity | 原生 `--conversation <ID>`，核对 `conversation_id` | 已验证 CLI 帮助和模拟进程的双轮参数、权限与回执。未验证真实账号 |
| DeepSeek Harness | headless `--session-id session-…`，核对终态标识 | 新版协议用进程夹具验证。本机旧版 0.1.1-rc.2 不支持 |
| 其他成员 | 仅开放已登记的原生执行成员 | Kimi Code 的文本入口和独立模型的 Hub 工具不经此路径 |

主进程负责把工作目录、项目、候选版本、授权、账号和模型指纹绑定到同一成员会话。原生层只接受已授权的 `worker` 调用，保留原生工具、沙盒、本轮超时、取消信号与用量标签。每次派发只调用注入的已计量适配器一次。取消后不采纳迟到回复，进度只保留工具类别。

- `new` 表示首轮成功并取得可保存的原生 ID。首轮成功但没有可信 ID 时只保留结果，标记 `unverified`。
- `verified` 要求本次执行成功且回执与指定 ID 一致。已要求续接却未能确认、找不到旧记录或出现冲突时，返回失败和 `unverified`。不隐式改用历史、不换成员、不自动重发。已发生的文件改动需要检查。
- `history` 由调用方用于标识明确提供的历史重建。原生层不会把历史重建标成原生续接。
- **执行中只能保存下一轮草稿。** 下文的 `app-server` 同轮指导属于单独实验，当前工作入口不发送 `turn/steer`。

### 同一候选跨进程复验

2026-12-24 在 macOS 26.7.3 arm64、Node.js 24.19.0、codex-cli 0.179.0 实测。基线 `b0bab9f`，接口 `5af542c`。[可复跑实验](../test/workSessionNativeLoopback.test.ts) 使用临时 Git 工作树和独立 CLI 配置。每一轮都启动新的 Node 进程，重新创建计量包装与原生适配器，通过 `runWorker` 执行。模型端只有本机固定回复服务，写文件和权限判定由官方 CLI 实际执行。

1. 首轮通过工作沙盒写入 `FIRST`，测试程序在候选工作树提交该文件。
2. 之后将首轮 UUID 交给新进程，没有手动拼入旧问答。回环请求含上一轮问题及答复，第二轮在同一文件追加 `SECOND`，读回 `FIRSTSECOND`。
3. 在适配器层对同一 ID 收紧为只读，原生命令返回非零退出码，目标文件未创建。原项目 HEAD 和文件始终不变。
4. 一个格式合法但不存在的 UUID 返回恢复失败。回环服务收到的请求增量为零，也没有启动新线程重试。计量层保守记录已发起的 CLI 尝试，不能据此推导实际收费。格式无效的 ID 在进入适配器前被拒绝，不占名额。

这组实验验证进程重建与原生工作目录续接。桌面应用重启后如何恢复项目及候选绑定，由主进程另行验收。其他系统、真实付费推理、远端账号状态、插件和子代理未实测。

从仓库根目录复跑。第一项使用模拟 CLI 子进程。第二项默认跳过，需要 macOS、本机可信的 Codex CLI 和回环监听权限。

```sh
npm test -- test/workSessionNative.test.ts
AGENT_HUB_TEST_CODEX_LOOPBACK=1 npm test -- test/workSessionNativeLoopback.test.ts
```

## v0.8.4 独立咨询与早期实验


2026-12-24，macOS 26.7.3 arm64，Node.js 24.19.0。基线为 `74a4e4d`，咨询协议为 `f62f71c`。

**v0.8.4 的独立咨询会向选定成员单独发问。** 它可以与执行任务使用同一个项目目录，但不会自动继承执行者的会话或 Lead 的判断。询问隔离工作树里的进度时，应先核对咨询所见的目录与基线。原项目中的文件未必包含执行者刚做的修改。

### 成员当前能做什么

| 成员 | Hub 中的咨询续接 | 咨询权限与工具边界 | 本机证据 |
| --- | --- | --- | --- |
| Claude Code | 成功返回 `session_id` 后可用 `--resume` | `--permission-mode dontAsk` 拒绝需要交互批准的动作。CLI 既有许可仍有影响 | 2.1.353 版本和帮助实测。传参、恢复和计量使用进程夹具 |
| Gemini / Antigravity | 成功返回 `conversation_id` 后可用 `--conversation` | `--sandbox --mode plan --disable-slash-commands`，不传执行模式的额外参数 | agy 1.6.3 版本和帮助实测。传参、恢复和计量使用进程夹具 |
| DeepSeek Harness | 兼容版本可用 `--session-id`，核对含 `session-` 前缀的会话标识 | headless 模式使用 `read-only` 和 `--approval-policy never` | 本机 0.1.1-rc.2 会被现有版本探测拒绝。新版协议只做进程模拟 |
| Codex | 独立咨询使用有限历史。原生 CLI 续接和同轮指导的独立实验见下文 | `exec --sandbox read-only`。执行任务仍使用各自的沙盒配置 | codex-cli 0.179.0 实机进程，模型端使用本机固定回复。另测当前 Hub 适配器 |
| Kimi Code | 有限历史 | 独立临时目录，工具和子代理列表均为空，仅读取提供的文本 | 本机 PATH 未找到 kimi，版本检查及调用使用进程夹具 |
| API 与本机独立模型 | 有限历史 | 只读文本调用，咨询不启动 Hub 工具循环 | 注入适配器与计量测试，未验证真实模型、账号和服务 |

只读限制由各适配器和原生工具实际执行。咨询不会向执行任务注入额外参数，也不会把写入许可转给咨询。不能据此对全部 CLI、项目插件、Skills、MCP 或子代理承诺系统级隔离。原生登录、交互批准、账号并发限制及实际模型理解能力本次未验证。

### Codex 实机实验

使用独立临时 Git 仓库、全新的 `HOME` 和 `CODEX_HOME`。CLI 的模型提供方指向随机端口的 `127.0.0.1` 固定回复服务。环境白名单中没有用户账号或模型密钥。测试没有向真实模型发起推理、安装依赖或修改真实项目。工具调用指令由夹具预先写定，文件操作与进程、会话、沙盒、协议响应由本机 Codex 实际完成。

| 验证点 | 观察结果 |
| --- | --- |
| 实际工作和工具回执 | `exec --sandbox workspace-write --json` 在测试仓库执行一次固定写入，退出码为 0，文件内容为 `WORKER_OK`。记录到 `thread.started`、工具事件和 `turn.completed` |
| 重开与续接 | 退出后另启进程，明确指定 `exec resume <thread_id>`。两次线程 ID 相同。回环服务第二轮实际收到了前一轮问题、前一轮回答和补充要求 |
| 独立咨询 | 同目录的 `read-only` 进程使用不同的线程 ID。请求未附上执行者的回答。尝试写另一个测试文件时工具退出码非零，文件没有创建。Git HEAD 保持不变 |
| 当前 Hub 运行中追加 | [进程封装](../src/core/exec.ts) 一次写入后关闭 stdin。[Codex 适配器](../src/core/adapters/codex.ts) 使用 `exec`，只在发起新一轮工作时传递已绑定的原生 ID，当前没有向正在执行的轮次投递新消息的通道 |
| 独立实验协议 | 另起 `codex app-server --listen stdio://`，发出 `thread/start` 和 `turn/start`。在回环服务挂起第一个响应时发送 `turn/steer`。错误的 `expectedTurnId` 被拒绝，正确请求收到原 `turnId`。同轮第二个模型请求含初始要求和补充要求，未含被拒绝的内容。最后收到同一轮的完成事件 |

**一轮可以包含多次底层请求。** 本次同轮指导产生了两次回环请求。将来接入此协议时需要单独处理追加的计量、停止和迟到回执。收到对应确认前不能显示已送达，也不能承诺追加免费。当前版本没有启用这个实验通道。

实验中的临时目录可能导致 CLI 报告无法创建 PATH 辅助程序，模拟提供方也没有真实模型元数据。上表仅记录已核对的行为。该实验没有证明其他 CLI 版本、其他平台或真实账号会有相同结果。

### 调用与隔离约定

- [咨询入口](../src/core/consultations/index.ts) 接受一个已计量的成员适配器。每次明确发送最多调用一次 `adapter.run`，标签为 `consultation`，`taskId` 取话题 ID。成员标识必须精确匹配，包括自定义成员名。没有 Lead 规划、额外总结、自动转交或失败重派。
- 主进程负责当前项目身份、话题归属、成员及配置指纹、发送权限和附件来源。原生 ID 只能来自这一话题中成功完成的同一成员咨询。不得从界面请求、其他话题、Lead 或可写任务借用。带 ID 续接时不重复附加历史。续接失败或回复未确认同一 ID 时停止。
- 没有可用原生 ID 时，最多引用本话题最近 12 条记录，每条截取至多 4000 个 UTF-16 代码单元，序列化历史合计最多 12000 个。只投递角色与文本。当前问题单独保留。图片只传本轮明确选择并经主进程验证的临时图片路径。
- 沿用调用方的超时和取消信号。派发前取消不会启动进程，派发后取消会丢弃迟到结果。计量层保留已启动的调用，只有适配器明确返回 `dispatched: false` 才释放名额。缺失的 Token 数保持未上报。正常返回不包含原始 stdout、stderr 或工具事件。
- [进程夹具](../test/consultationEngineProcess.test.ts) 实际启动临时 Node 子进程，模拟各成员的 CLI 输出。分别停止执行者和咨询者时，另一方成功结束，已派发的两条计量仍在。日限为 1 时主任务与咨询只启动一个进程。仅本地模式阻止云端进程。以上不涉及真实账号并发。

### 如何复跑

从仓库根目录使用已有依赖。常规回归不需要任何厂商账号或 CLI。

```sh
npm run typecheck
npm test -- test/consultationEngine.test.ts test/consultationEngineProcess.test.ts
```

[原生实验](../test/consultationEngineNative.test.ts) 默认跳过。在已安装受信任 Codex CLI 的 macOS 上显式开启，需要允许本地回环监听。复跑会在临时目录创建一次性 Git 提交并输出基线 SHA。结束后清理本次进程、仓库、会话和回环服务。

```sh
AGENT_HUB_TEST_CODEX_LOOPBACK=1 npm test -- test/consultationEngineNative.test.ts
```
