# 模型与连接

原有项目保留自己的团队。新服务默认关闭，连接成功后，需要在每个项目的「团队」里勾选成员并保存。

## 选择连接方式

| 入口 | 准备工作 | 如何验证 |
| --- | --- | --- |
| 账号 → 官方 CLI → Kimi Code | 安装并登录 Kimi Code 2.10 或更新的 2.x 版本。安装按钮使用 `@moonshot-ai/kimi-code@2.10.1` | 通过连接向导测试，或启用后点「测试连接」 |
| 账号 → 云端 API（开发版） | 选择千问、MiniMax、GLM、Grok 或豆包，选择区域并填写模型和密钥 | 核对系统弹窗中的服务商、地址和模型，确认保存后再测试 |
| 账号 → 本地模型 → Ollama | 启动本机服务，先在 Ollama 中准备好模型，默认端口 11434 | 检测连接，选择本机模型，再点该行的「测试」 |
| 账号 → 本地模型 → LM Studio | 启动本机服务器，默认端口 1234。确认本机 lms 可用、LM Link 已关闭 | 需要本地文件和服务器状态都可核实。来源未知的模型只能查看 |
| 账号 → 自定义 API | 填写支持 Chat Completions 的 HTTPS 基础地址、模型 ID 和密钥，在系统弹窗核对地址 | 保存后单独测试。服务商可能对测试和对话计费 |

开发版首次向导里可以直接选择「云端 API」「本地模型」或「自定义 API」。服务连接检测只读取元数据，测试模型才会发送固定的简短问题。选好本地模型后会记住端口和默认模型，每个服务可以各选一个。在输入框下方可以为项目成员单独指定模型。想同时用两个本地模型，可以在「团队」中添加同一服务的两个具名成员，例如「规划」和「复核」，分别选择各自的模型。

Kimi Code、本地模型、云端 API 与自定义 API 均用于文字对话、规划、评审和总结。可以粘贴文字或附上文本文件。模型列表里的「工具调用」「视觉」描述模型自身的能力。Agent Hub 在此版本没有给这些连接开放文件读写、命令执行或媒体生成。只启用这些成员时，负责人会在对话里给出分析和步骤。需要修改文件时，请在团队中启用 Claude Code、Codex、Gemini 或 DSH，并选择允许执行的模式。

## 云端 API

1. 在「账号 → 云端 API」选择服务商。每家有一个独立的连接，所有项目共用。切换服务商或区域时，未提交的密钥会清空。
2. 在对应服务商控制台查看已开通、支持 Chat Completions 的模型 ID。使用与区域相符的标准 API 密钥。核对地址和模型后保存。豆包也可以填火山方舟接入点 ID。
3. 点击「测试已保存的连接」。测试发送简短固定问候，可能单独收费。「已保存」只表示配置存在。切换区域或更换默认模型需要再次输入密钥。
4. 在目标项目中打开「团队」，勾选成员并指定负责人或总结人。只启用云端 API 成员时可以对话、分析或规划。需要执行文件任务时另选支持执行的成员。
5. 在「用量」查看项目调用和服务商返回的 Token 数。没有订阅额度接口的成员不会占用左下角的额度栏。删除某家连接只移除本机记录，撤销密钥请到对应服务商的控制台。

| 服务商与配置 ID | 标准接口文档 | 桌面选择 |
| --- | --- | --- |
| 千问 `qwen` | [千问 AI 平台与 QwenCloud](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) | 国内、国际 |
| MiniMax `minimax` | [国内](https://platform.minimax.cn/docs/api-reference/text-openai-api) · [国际](https://platform.minimax.io/docs/api-reference/text-openai-api) | 国内、国际 |
| GLM `glm` | [智谱](https://docs.bigmodel.cn/cn/guide/start/quick-start) · [Z.AI](https://docs.z.ai/api-reference/introduction) | 国内、国际 |
| Grok `grok` | [Chat Completions](https://docs.grok.com/developers/model-capabilities/legacy/chat-completions) | Grok API，请确认该模型仍支持此接口 |
| 豆包 `doubao` | [火山方舟对话 API](https://docs.volcengine.com/docs/ark/chat-api?lang=zh) | 北京 |

云端 API 成员默认关闭，不继承 CLI 登录态。订阅、Coding Plan 或 Token Plan 可能使用不同端点或密钥。有关非交互执行限制，见[官方 CLI 核验](VENDOR_CLI.md)。如果本机已经通过 Ollama 或 LM Studio 加载了兼容的 Qwen、GLM 等模型，请在「本地模型」选择已核验的模型，并在团队里使用对应的本地服务。不会自动下载权重。

命令行版使用每家独立的一组环境变量。例如千问读取 `AGENT_HUB_QWEN_API_BASE`、`AGENT_HUB_QWEN_API_MODEL`、`AGENT_HUB_QWEN_API_KEY`。其他服务将 `QWEN` 换成 `MINIMAX`、`GLM`、`GROK` 或 `DOUBAO`。三项需同时提供。基础地址须与[服务商地址表](AGENT_MASCOTS.md#云端-api)一致，程序会追加 `/chat/completions`。密钥只放在本机密钥管理器或进程环境，不要提交到项目。

## 按项目决定推理位置

打开项目的「用量」面板，在「项目工作模式」切换。执行中需要先等任务结束。

- **本地优先**适合混合团队。可用的本机模型优先对话和总结。没有就绪的本机模型时，可以由已启用的云端成员接手。团队评审、执行、附件解析、交接和总结都可能发送项目内容到云端。
- **仅本地**适合只做文字分析的项目。对话只派给已启用且通过核验的本机模型，不使用云端成员兜底。没有可用的本机模型就停止并提示。该模式不执行文件任务、直接操作或媒体创作，也不能通过云端成员解析非文本附件。
- **均衡、节省、高质量**保持原有策略，按团队和角色选择模型。

仅本地控制本项目的模型派发。软件更新、CLI 状态检测、已单独授权的订阅额度查询和其他项目仍可联网。切回云端后，已有对话上下文和已启用的项目记忆可能随下一次请求发送给相应服务。需要隔离上下文时，请先新建对话并检查项目说明和记忆。

## 凭证与计量

- Kimi 使用官方 CLI 自身的配置和登录。适配器在临时目录加载无工具、无子代理的配置。请使用新版 [Kimi Code](https://github.com/MoonshotAI/kimi-code)。旧版 Python CLI 需要[迁移](https://github.com/MoonshotAI/kimi-cli/issues/2661)。
- 自定义 API 的地址应包含服务根路径，例如 `https://api.example.com/v1`。程序会追加 `/chat/completions`。不要把密钥写到 URL 或项目文件中。桌面版只保存一个自定义连接，所有使用该连接的项目共用它。系统安全存储不可用时拒绝保存。移除连接会删除本机保存的密钥，撤销服务端密钥需前往服务商控制台。
- 命令行版读取同一套本地模型选择。使用自定义 API 时，请通过当前进程环境同时提供 `AGENT_HUB_API_BASE`、`AGENT_HUB_API_MODEL` 和 `AGENT_HUB_API_KEY`。命令行不会解密桌面密钥。运行 `agent-hub doctor` 检查状态，`--ping` 会向启用的模型发送测试。
- 项目调用按现有规则计入本机用量和预算。模型没有报告 Token 时显示未知。账号页的连接测试独立于项目预算，服务商仍可能计费。
- 本地推理仍依赖你信任的本机服务如实报告状态。详见[本机来源核验和兼容性限制](LOCAL_MODELS.md#服务与来源边界)。
