# 云端模型的 CLI 接入核验

2026-12-20 核对了[接入备忘](AGENT_MASCOTS.md)中优先级最高的三家。当前使用各自的 API 连接。Agent Hub 不会读取这三家 CLI 的登录凭证，也不会在 API 失败时自动改用 CLI。API 和 CLI 的授权、套餐及计费需要分别确认。

本机 PATH 中未找到 `qwen`、`mcode` 或 `zcode`。以下记录来自官方文档与源码，尚未做真机登录、推理、并发或扣费测试。

## 暂缓后台调用的依据

| 产品 | 官方登录与单次请求入口 | 待确认的边界 |
| --- | --- | --- |
| Qwen Code | [登录向导](https://qwenlm.github.io/qwen-code-docs/zh/users/configuration/auth/)中使用 `/auth`，单次请求用 `qwen -p` | [无头模式](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)说明，`--safe-mode` 会禁用自定义配置，但保留内置工具和内置子代理。`--max-tool-calls 0` 限制执行次数，工具定义仍可能出现在模型请求中。需在明确版本上检查零预算是否阻止所有实际调度，并核验文件引用展开。 |
| MiniMax Code | [登录](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/README.md)使用 `mcode login`，国际账号加 `--region global`。可评估 `mcode exec --mode lightweight` | 轻量模式会清空模型工具列表。运行时另有用户和插件钩子，需要验证能否同时关闭。 |
| GLM · ZCode | [设备授权](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/auth-login.md)使用 `zcode login`。[命令参考](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/02-cli-reference.md)列出 `-p` 和 `--json` | 当前参考文档中 `--prompt` 默认使用 `yolo`，不适合直接用于后台。`--disallowed-tools` 按名称排除工具。未确认存在可拒绝所有新增工具、插件与子代理的开关。 |

### MiniMax Code v0.8.5 的候选路径

[参数解析](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/packages/tui/src/headless/invocation.ts#L110-L145)要求轻量模式创建新会话，拒绝同时恢复会话。可以通过标准输入提供纯文本，再从 JSON 结果提取最终回答和实际报告的用量。

[回合执行逻辑](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/packages/harness/src/agent-host/execution/executor.ts#L199-L249)先进入钩子处理流程，随后才为轻量请求[清空工具列表](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/packages/harness/src/agent-host/execution/executor.ts#L741-L752)。[运行时装配](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/packages/local-runtime-v2/src/application/session/runtime-plugin-hook-composition.ts#L47-L68)还会注册[用户和项目两处钩子来源](https://github.com/MiniMax-AI/minimax-code/blob/v0.8.5/packages/local-runtime-v2/src/service/hook-config/turn-hook-source.ts#L55-L68)。因此只切到空工作目录、替换配置文件，仍不足以证明用户级钩子已禁用。后续应先验证专用登录配置能否隔离插件、钩子和 MCP，并在条件不满足时拒绝请求。

## Grok 与豆包

- [Grok Build 命令参考](https://docs.grok.com/build/cli/reference)和[非交互模式](https://docs.grok.com/build/cli/headless-scripting)列出了权限规则和部分功能开关。尚未验证后台运行时登录复用、工具限制与项目配置隔离的组合。
- [Doubao CLI 软件包说明](https://www.npmjs.com/package/@bytedance/doubao-cli)提供单次任务入口。尚未核实如何稳定选择模型、限制工具执行和解析结构化结果。

本机也未找到 `grok` 或 `doubao`。这两家只提供 API 入口。

## 开放 CLI 前的验收

1. 锁定官方版本，分别核验 macOS 和 Windows 的启动方式。版本无法识别或缺少必要选项时，停止调用并给出说明。
2. 先在空白临时工作目录和独立测试配置中运行，使用模拟服务与合成数据。分别为用户钩子、项目钩子、MCP、子代理、历史会话和文件引用设置可观察标记。核对进程记录、文件变化及实际请求，确认没有执行额外动作或夹带未提供的上下文。
3. 测试拒绝写入、执行命令和媒体任务。覆盖中断、超时、限流、无效凭证、截断 JSON、缺失用量及工具调用事件。只返回最终文本和已报告的用量，不保存密钥或原始诊断输出。
4. 用户明确选择 CLI 并同意可能的计费后，再用独立测试账号验证登录复用、并发和实际套餐消耗。失败时保持原连接选择。
