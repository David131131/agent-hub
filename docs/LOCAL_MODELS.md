# 本地模型接入与集成说明

本模块提供 Ollama 和 LM Studio 的只读推理及独立管理面板。它不注册正式 IPC，不安装服务或下载模型，不创建云端连接。主开发负责将模块接入账号页、项目设置、团队成员和路由。单独检出此分支时可直接运行下方的独立 Electron 检查。

## 用户操作

1. 在本机打开 Ollama，或在 LM Studio 的 Developer 页面启动本地服务器。先用相应应用自行准备模型。
2. 使用服务默认端口或输入自定义端口后保存。按 Enter 保存，按 Escape 取消编辑。先点「测试连接」，再点「刷新列表」。连接测试只检查服务，模型测试会发送固定的简短提示，可能将已安装的模型载入内存。
3. 查看模型参数、大小、加载状态、上下文和能力。悬停在模型名称上可查看模型 ID 和各项能力。每个服务可以分别选择一个模型。移除模型后，重新选择前不会自动改用其他模型。
4. 显示来源未知时先检查服务是否支持模型详情。如果使用 LM Studio，请检查本机自带的 lms 是否可用、端口是否一致、LM Link 是否关闭。模块不会代替用户更改 LM Link 设置。无法核实来源时，「测试」和正式推理都会拒绝派发。

## 交给主开发的接口

核心入口为 [src/core/localModels/index.ts](../src/core/localModels/index.ts)。完整类型见 [types.ts](../src/core/localModels/types.ts)，错误码见 [errors.ts](../src/core/localModels/errors.ts)。使用 Node 20 及以上版本。无需新增依赖。

| 导出函数 | 返回值 | 默认总超时 |
| --- | --- | --- |
| `detectLocalService(service, options?)` | `Promise<LocalServiceStatus>` | 3 秒 |
| `listLocalModels(service, options?)` | `Promise<LocalModelInfo[]>` | 10 秒 |
| `getLocalModelCapabilities(model, options?)` | `Promise<LocalModelCapabilities>` | 10 秒 |
| `testLocalModel(model, options?)` | `Promise<LocalRunResult>` | 60 秒 |
| `runLocalModel(model, prompt, options)` | `Promise<LocalRunResult>` | 180 秒 |

`LocalServiceConfig` 只接受 `provider`、`host?` 和 `port?`。服务商为 `ollama` 或 `lmstudio`，主机仅接受 `127.0.0.1` 或 `::1`，端口必须是 1 到 65535 的整数。不要把 UI 状态或项目配置整个传给服务参数。`LocalModelRef` 由 `{ service, modelId }` 构成，使用模型的 `id`，不能用显示名称代替。

```ts
import {
  detectLocalService, listLocalModels, runLocalModel,
  type LocalServiceConfig, type LocalRunOptions,
} from './localModels/index.js'

const service: LocalServiceConfig = { provider: 'ollama', port: 11434 }
const status = await detectLocalService(service)
if (status.status !== 'online') throw new Error(status.message)

const models = await listLocalModels(service)
const selected = models.find(item => item.id === savedModelId)
if (!selected?.dispatchAllowed) throw new Error(selected?.blockedReason ?? '请重新选择本机模型')

const options: LocalRunOptions = {
  mode: 'readonly',
  history: approvedMessages,
  systemPrompt: approvedSystemPrompt,
  stream: true,
  signal: controller.signal,
  onOutput: (chunk, stream) => sendProgress(chunk, stream),
}
const result = await runLocalModel({ service, modelId: selected.id }, prompt, options)
```

- `LocalRequestOptions` 允许传入 `signal` 和正整数 `timeoutMs`。检测失败通过状态返回。列表和能力查询失败抛出带 `code` 的 `LocalModelError`。推理与模型测试失败返回 `ok: false`、`errorCode` 和脱敏提示。处理取消和超时时不要自动重放，不要向云端回退。
- `LocalRunOptions` 复用 `AgentRunOptions` 中的取消、超时、系统提示、输出回调、Schema 和计量标签。只传入明确批准的文本上下文，支持 system、user 和 assistant。不要传工作目录、文件路径、CLI 原生会话 ID 或写权限。模块不自行读取项目、记忆或附件。
- `LocalRunResult` 兼容 `AgentRunResult`。最终文本在 `text`，普通进度走 `onOutput(chunk, 'stdout')`，不透传原始协议、内部推理和工具参数。`exitCode` 为 null，标准输出、错误输出字段为空。只返回解析后的 `toolCalls`，所有工具参数均须按不可信输入重新校验。模块没有命令执行或文件修改通道。
- JSON 使用 `format: 'json'` 或 `schema`。校验范围见 [structured.ts](../src/core/localModels/structured.ts)，覆盖仓库计划、调整和媒体所需的对象、数组、必填字段、枚举、anyOf 和长度等约束。无法支持的 Schema 关键字会返回错误，禁止解析外部引用。主开发仍需进行计划和工具的业务校验。
- `usage.inputTokens`、`usage.outputTokens` 和 `tokens` 取实际字段。服务未报告总数时，仅在输入及输出计数均有效时相加。未报告与零分开，不推算价格。请通过统一计量层记录一次调用，避免对分片或发现请求重复计量。正式执行应在路由和预算预检时先检查模型可派发性，并保留执行前的再次核验。

## 服务与来源边界

| 服务 | 发现与能力 | 聊天 |
| --- | --- | --- |
| Ollama，默认 11434 | `/api/version`、`/api/tags`、`/api/ps`、`/api/show` | `/api/chat`，NDJSON，读取 prompt_eval_count 和 eval_count |
| LM Studio，默认 1234 | `/v1/models`、`/api/v1/models` | `/v1/chat/completions`，SSE，读取 usage |

只使用固定路径和回环 IP 直连，拒绝全部重定向。服务返回的地址不会成为请求目标。请求和单次响应上限各为 16 MiB。未接入鉴权密钥，服务返回 401 或 403 时显示需要认证。超时覆盖发现、来源核验和整个响应体。中断连接后，服务端回收资源的时间取决于服务实现。

- [Ollama 的本地 API 可以转发到云端](https://docs.ollama.com/cloud)。派发时结合已安装条目、摘要、大小、文件格式、[模型详情](https://docs.ollama.com/api-reference/show-model-details)和运行中摘要判断。远程字段优先阻断，避免单凭名字或回环地址判断。缺少必要证据则为 unknown。
- [LM Link 允许其他设备处理本机 HTTP 请求](https://lmstudio.ai/docs/developer/core/lmlink)。OpenAI 列表可用于展示。仅在与[原生列表](https://lmstudio.ai/docs/developer/rest/list)中的本地文件信息唯一匹配、类型为 llm 且状态核验成功时放行。通过固定的用户主目录 `.lmstudio/bin/lms`（Windows 使用 lms.exe）依次查询 [server status --json](https://github.com/lmstudio-ai/lms/blob/main/src/subcommands/server.ts) 和 [link status --json](https://github.com/lmstudio-ai/lms/blob/main/src/subcommands/link/status.ts)。分别要求服务器正在运行并匹配目标端口，且 LM Link 明确报告 deviceDisabled、无连接设备且没有相反的在线信号。每次状态查询最多 3 秒，不使用 shell、项目目录、模型生成的参数或 PATH 查找 CLI。旧版、非标准安装目录、仅 OpenAI 兼容、无法核实的 IPv6 服务会限制为只展示。此次没有真实 LM Studio 实机验收。
- 模块信任本机服务及用户自己安装的官方 CLI 如实报告状态。这些检查无法鉴别冒充服务的本机进程，也不能锁住第三方服务在核验与生成之间的配置变化。严格离线环境应在服务本身同时关闭云端和跨设备能力。
- 能力采用 supported、unsupported 和 unknown。成功的文本、流式、结构化、工具返回只作为短时能力证据，内存最多 128 项，5 分钟过期。不会据此放宽来源校验。图片理解仅检测能力，本阶段不发送图片。

## 桌面集成

从 [组件入口](../desktop/src/components/localModels/index.ts) 导入 `LocalModelsPanel`。完整受控属性见 [desktop/src/shared/localModels.ts](../desktop/src/shared/localModels.ts)。

- 主进程保存端口和本机默认模型，按项目选择覆盖值。在账号页传入两个 `LocalServiceViewState`，每项提供 `service`、`models`、`status?`、`selectedModelId?`、`busy?`、`testingModelId?` 和 `feedback?`。每项的 selectedModelId 优先于面板级 selected。切换端口或项目时立即清空旧列表和旧选择，丢弃过期响应。
- 主开发在主进程、preload、IPC 参数校验和 HubClient 中接入回调。渲染端只传服务商、合法端口、模型 ID 和操作 ID。取消通过主进程持有的 AbortController 完成。不要跨 IPC 传函数、AbortSignal、凭证、命令、任意地址或允许派发的信任标记。
- `onDetect` 只检测连接。主控制器可在进入面板或连接成功时调用列表函数。`onRefresh` 刷新列表，`onTestModel` 只响应明确点击，`onCancelTest` 取消对应请求。`onSelect` 由主控制器持久化用户选择，`onPortChange` 只在保存有效端口时触发。
- 注册表与 Adapter 由主开发统一包装。只支持只读角色或阶段，禁止映射为可写 worker，不可将模型的工具训练能力等同于操作系统执行权限。模型生成的所有工具请求交给正式权限流程。

## 回归测试

在仓库根目录、已按锁文件安装依赖后运行。

```sh
npm run typecheck
npm test -- test/localModels.test.ts --testTimeout=60000
npm run build
npm run desktop:build
desktop/node_modules/.bin/electron desktop/test/localModels.electron.cjs
```

测试使用临时目录、随机回环端口和模拟 lms 状态。独立 Electron 脚本使用真实构建的主题 CSS、临时用户目录、模拟 props 和禁网窗口。可传入截图目录作为最后一个参数。默认保存到 `desktop/dist/local-model-shots`。
