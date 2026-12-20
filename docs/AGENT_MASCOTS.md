# Agent Hub 角色形象与接入备忘

## 开发进度

开发分支已加入五家的[独立 API 连接](MODELS.md#云端-api)以及千问、MiniMax、GLM 和 Grok 的像素角色。连接测试使用模拟服务，实际账户和计费仍待验证。官方 CLI 的后台执行限制见[核验记录](VENDOR_CLI.md)。豆包暂用静态「豆」字，仓库暂未提供可分发的官方形象素材。可参阅[火山引擎豆包大模型商标使用规范](https://docs.volcengine.com/docs/ark/volcengine-doubao-trademark-usage-specification?lang=zh)。

本地开发分支也已整合 [PR #7](https://github.com/David131131/agent-hub/pull/7) 的 Kimi、Ollama、LM Studio 和自定义 API 角色。共 12 套像素角色，每套包含待机、工作、思考、完成和两帧打字图。同一服务的不同具名成员共用角色形象，分别显示各自的任务状态。

## 豆包（Doubao）｜已确定

豆包沿用官方形象，保留它原本的喜感。和其他二次元角色站在一起时，这种反差就是笑点。

原提案「糯米团子娘」已取消，无需另画拟人立绘。

## 接入优先级建议

以下为 2026-12-20 的原始接入提案及验证优先级。

| 优先级 | Agent | 形象 | 建议先验证 | 理由 |
| --- | --- | --- | --- | --- |
| P0 | Qwen | 千问蝶姬 | CLI、API、本地 | 有订阅登录和小参数模型，适合先验证个人电脑上的使用体验。 |
| P0 | MiniMax | 赤焰兔娘 | CLI、API | 官方提供非交互执行、流式 JSON 和 SDK，便于接收任务进度。 |
| P0 | GLM | 黑狐娘 | CLI、API、本地 | 可覆盖国内智谱账号和本地部署，需核对套餐扣费。 |
| P1 | Grok | 黑曜血姬 | CLI、API | 优先验证桌面登录后的后台调用。公开权重的硬件门槛较高。 |
| P1 | 豆包 | 官方形象 | CLI、API | 需确认 CLI 能否指定 Seed 版本、返回结构化结果和控制执行权限。 |

## 官方 CLI 登录与后台调用

五家均提供官方 CLI 账号登录入口。用户能在终端登录，不代表订阅一定覆盖后台批量任务。接入前需分别核对登录态复用、额度、并发限制和权限审批。

| Agent | 账号登录 | 非交互入口与注意事项 |
| --- | --- | --- |
| Qwen | 在 [Qwen Code](https://qwenlm.github.io/qwen-code-docs/zh/users/configuration/auth/) 中输入 `/auth`，选择 Qwen Account with Subscription，按提示在浏览器授权。 | [`qwen -p`](https://qwenlm.github.io/qwen-code-docs/zh/users/features/headless/)。OAuth 要求 chat.qwen.ai 的 Plus 或 Pro 订阅，国内账号权益需另核。无法完成浏览器授权的环境可用 API Key。 |
| MiniMax | [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 国内账号用 `mcode login`，国际账号用 `mcode login --region global`，在浏览器完成授权。 | `mcode exec` 支持流式 JSON，也可评估官方 SDK 或 ACP。 |
| GLM | [ZCode](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/auth-login.md) 使用 `zcode login` 进行设备授权。 | [`zcode -p`](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/02-cli-reference.md) 支持 JSON。按当前源码文档，默认权限模式为 `yolo`，接入前应明确限制工具权限，并核对 BigModel 与 Z.AI 的 Coding Plan 计费。 |
| Grok | [Grok Build](https://docs.grok.com/build/overview) 首次运行 `grok` 时通过浏览器登录，无浏览器时可用 `grok login --device-auth`。 | `grok -p` 支持流式 JSON。另可通过 ACP 接入。官方为 CI 和脚本列出的认证方式是 API Key。 |
| 豆包 | 字节跳动的 [Doubao CLI](https://www.npmjs.com/package/@bytedance/doubao-cli) 使用 `doubao login` 登录。 | `doubao -p` 可发起任务。需要固定模型版本时，优先核对火山方舟的模型 ID。 |

## 云端 API

使用对应平台的 API Key、模型 ID 和匹配的服务地址。下表列出标准 API 的基础地址示例。Coding Plan 或 Token Plan 可能使用专用密钥和地址，需按套餐文档配置。

| Agent | 官方入口与基础地址示例 |
| --- | --- |
| Qwen | [千问 AI 平台与 QwenCloud](https://qwenlm.github.io/qwen-code-docs/zh/users/configuration/auth/) 国内用 `https://maas.qianwenaiapi.com/compatible-mode/v1`，国际用 `https://maas.qwencloudapi.com/compatible-mode/v1`。 |
| MiniMax | [国内](https://platform.minimax.cn/docs/api-reference/text-openai-api)用 `https://api.minimax.cn/v1`，[国际](https://platform.minimax.io/docs/api-reference/text-openai-api)用 `https://api.minimax.io/v1`。 |
| GLM | [智谱开放平台](https://docs.bigmodel.cn/cn/guide/start/quick-start)用 `https://open.bigmodel.cn/api/paas/v4`，[Z.AI](https://docs.z.ai/api-reference/introduction) 用 `https://api.z.ai/api/paas/v4`。 |
| Grok | [Grok API](https://docs.grok.com/developers/quickstart) 使用 `https://api.grok.com/v1`，需核对目标模型对 [Chat Completions](https://docs.grok.com/developers/model-capabilities/legacy/chat-completions) 的支持。 |
| 豆包 | 在[火山方舟](https://docs.volcengine.com/docs/ark/quick-start?lang=zh)创建项目 API Key，选择已开通的豆包模型 ID。北京区域使用 `https://ark.cn-beijing.volces.com/api/v3`。 |

Agent Hub v0.7.0 的[自定义 API 入口](MODELS.md)会自动追加 `/chat/completions`。只支持 Responses API 的模型需要另做适配。连接测试可能计费，密钥不要写入仓库。

## 本地部署

先核对具体型号的权重、许可和硬件需求。公开权重与云端服务使用的模型版本可能不同。若有兼容的本地版本，可在 Ollama 或 LM Studio 中加载，再按[本地模型说明](LOCAL_MODELS.md)连接并核验来源。下列官方推理示例不保证能直接通过这两个服务运行。

| Agent | 可评估的权重与部署方式 |
| --- | --- |
| Qwen | [Qwen3-8B](https://huggingface.co/Qwen/Qwen3-8B) 可用 Transformers 加载。个人电脑优先评估兼容量化版。 |
| MiniMax | [MiniMax-M2.5](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/tree/main) 原始权重约 230 GB，可参考[官方 vLLM 部署指南](https://github.com/MiniMax-AI/MiniMax-M2.5/blob/main/docs/vllm_deploy_guide.md)。另有 [M3.1-Flash](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash) 可评估。 |
| GLM | [GLM-4-9B-Chat](https://huggingface.co/zai-org/glm-4-9b-chat) 可用 Transformers 加载，[GLM-4.7-Flash](https://huggingface.co/zai-org/GLM-4.7-Flash) 可参考官方 vLLM 示例。 |
| Grok | [Grok 2](https://huggingface.co/xai-org/grok-2) 是旧版公开权重，约 500 GB。官方 SGLang 示例需要 8 张显存各超过 40 GB 的 GPU。 |
| 豆包 | 字节 Seed 团队公开了 [Seed-Coder-8B-Instruct](https://huggingface.co/ByteDance-Seed/Seed-Coder-8B-Instruct) 和 [Seed-OSS-36B-Instruct](https://huggingface.co/ByteDance-Seed/Seed-OSS-36B-Instruct)，可用 Transformers 评估。尚未找到当前商用豆包同版本的公开权重。 |
