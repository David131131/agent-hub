# Agent Hub v0.6.1 协助接口与联调

公共类型从 `desktop/src/shared/types.ts` 导入。主进程负责验证、恢复和执行。前端继续订阅工作区事件并调用 `client.respond(dir, conversationId, { id, action, ... })`。为兼容历史数据，新增字段均可缺省。

## 请求和结果

| 字段 | 用法 |
| --- | --- |
| `HelpCard.id` | 当前操作凭据。按项目、对话和此 ID 隔离草稿及提交锁。恢复后必须使用新 ID。 |
| `stableId` | 关联同一问题的不同恢复实例。旧数据回退至原请求 ID。不能用它提交答案。 |
| `query.reason / completed / nextStep` | 分别为阻塞原因、已完成工作、后续计划。旧数据回退到 `summary`，不猜测缺失内容。 |
| `phase` | 保留 `waiting / checking / resuming / interrupted`。同一 Agent 可以同时有运行任务和等待请求，按参与者的 `taskId` 关联。 |
| `verification` | `status` 为 `checking / failed / verified`。失败时展示 `message`，用 `code` 和 `retryable` 判断是否适合原条件重试。 |
| `recovery` | `scope` 为 `request / run`，`requestIds` 和 `taskIds` 表明恢复范围。不可恢复时展示 `reason`。实际恢复前还会核对分支和工作目录。 |
| `ChatMessage.assistance` | 系统消息保留原有 `content`。展开可读问题、参与者、决定、处理结果、`outcome` 与毫秒时间 `resolvedAt`。答复确认仅表示协助已处理，最终任务结果以交付报告为准。 |
| `ConversationSummary` | `pendingAssistance` 与 `interruptedAssistance` 按请求计数。共享登录只占一项。 |
| `NotificationTarget.requestId` | 点击通知时先核对项目和对话，再选中该请求。已过期时不自动处理其他卡片。 |

## 操作语义

- `answer` 支持选项索引、最多 1800 字的文本、一个最多 8000 字节的 TXT、MD、CSV 或 JSON 文件。自由输入和文件正文只给当前执行成员，协助历史仅记摘要。模型输出和第三方 CLI 自身日志可能包含其引用的资料。
- `login / switch` 仅打开固定的 GitHub CLI 登录或切换命令。`verify` 做一次手动检查。`watch / unwatch` 开启或关闭当前请求的自动检测。前端读取 `autoVerify`，不另起定时器。自动检查期间可发送 `unwatch` 取消在途验证。
- 轮询从 3 秒开始退避，间隔上限为 30 秒，最长 10 分钟。切换账号、遇到不可自动重试的错误、停止任务和重启会结束检测。未识别仓库时只验账号，需要 `answer` 再确认。自动检测无法确认分支时需改用手动验证。登录不授权推送。
- 可重试错误包括 `authentication / network / permission / unknown`。遇到 `missing_cli / remote_changed / rate_limit / account_changed / checkout_changed / expired` 时根据消息引导用户处理。未识别的错误码以消息和 `retryable` 为准。
- `decline` 停止当前请求涉及的任务。`skip` 要求成员跳过 GitHub 写操作，保留本地成果。
- `resume` 对任务计划按整次运行恢复，对规划和直接执行按单请求恢复。临时授权、自动检测和验证成功标记不会恢复。先等待工作区事件，恢复调用可能直到整次作业结束才返回。
- `dismiss` 放弃当前中断请求，包含该请求的所有参与任务。`dismissAll` 仅清理同一运行。放弃前列出影响范围并二次确认。未放弃的请求可在重新打开项目后恢复，已放弃的前置任务会阻止其下游执行。

## 执行约束和回归

在独立 Git 工作目录或快照模式下，等待者释放执行名额。未启用动态复核或复核次数已用完时，后续批次可以读取已就绪前置任务的提交，在独立目录提前工作。前置提交无法干净合并时退回常规批次流程。原目录模式串行。等待期间不会为该任务反复启动模型。

运行 `npm test -- test/assistance.test.ts test/assistanceLifecycle.test.ts --testTimeout=60000` 可验证暂停、自动验证、取消、并发、历史与重启恢复。测试使用临时仓库和模拟认证，无需用户账号。
