<h1 align="center">Agent Hub</h1>

<p align="center">
  <strong>让你的编程 Agent 在同一个桌面工作台里协作。</strong><br>
  保留各家的原生工具和权限，在像素工作室看进度，预览改动后再决定是否采纳。
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="https://github.com/David131131/agent-hub/releases/latest"><strong>下载稳定版</strong></a> ·
  <a href="#第一次使用">快速上手</a> · <a href="#接入自己的-agent">接入自己的 Agent</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/showcase/studio-zh.gif">
  <img src="docs/images/showcase/studio-zh.png" width="980" alt="松间电台的像素工作室，Claude 和 Gemini 完成了布局与搜索，Codex 和 DSH 正在接入播放控制和测试快捷键。">
</picture>

*动图来自开发版的离线演示，项目、任务和文件均为虚构。* [查看静态图](docs/images/showcase/studio-zh.png)

**一个账号就能开始。** 直接选一位成员做事，或让**负责人**先出计划，核对分工、权限和写入位置。在**像素工作室**点成员名字，查看任务、跟踪进度或处理协助请求。也可以给同一家的 Agent [设置两个角色](docs/GUIDE.md#在一个项目里设置多个成员)，分别写功能和测试，共用账号额度。

## 下载安装

打开[稳定版下载页](https://github.com/David131131/agent-hub/releases/latest)，在 **Assets** 里下载对应安装包，安装后即可打开。桌面版自带运行环境，无需克隆仓库、编译源码或另装 Node.js。

| 电脑 | 安装方法 |
| --- | --- |
| Mac（Apple 芯片） | 打开以 `-mac-arm64.dmg` 结尾的文件，将 **Agent Hub** 拖入「应用程序」，再从那里启动。 |
| Windows 11 x64（实验性支持） | 运行 `-win-x64-Setup.exe`，或完整解压 `-win-x64.zip` 后打开 `Agent Hub.exe`。[Windows 指南](docs/WINDOWS.md) |

请在同一发布页核对包名、签名说明和校验值。校验不一致时停止安装。可下载的平台和实际功能以对应版本的发布说明为准。

**测试版** · [Beta 2 说明与已知问题](docs/BETA_2.md)介绍开发中的功能。公测包开放后，可到[全部版本](https://github.com/David131131/agent-hub/releases)查找标有 **Pre-release** 的版本。切换前先备份项目和设置。想体验开发中的改动，可以[从源码运行](#从源码运行)。

## 第一次使用

1. **先离线试用。** 在提供首次引导的版本中，点「创建示例项目」，选择已有仓库之外的位置。打开「专注花园」的预览，启用交互，试着启动计时器。体验示例无需账号，也不调用模型。也可以点「打开已有项目」，选择可信的文件夹。
2. **连接一位成员。** 在引导或「账号」里启用 Codex 或 Claude Code，按提示安装和登录，再测试连接。确认测试会发送一条简短请求，可能消耗额度。到项目「团队」中勾选刚连接的成员并保存。
3. **让成员修改副本。** 选中成员和「修改副本」，在「专注花园」里试试这条需求。

   > 增加深色主题开关。切换主题时，计时器要继续运行，任务列表也要保留。请检查手机宽度下的布局。

4. **预览和审阅。** 打开候选版本，切换两次主题，再核对文件差异。可以在原会话里继续改，也可以采纳。原目录模式和手动保存项目文件会直接改动原件，请先备份。

[首次使用指南](docs/FIRST_RUN.md) · [第二天继续工作](docs/BETA_1.md#第二天接着做) · [审阅与回滚](docs/GUIDE.md#审阅改动与回滚)

<details>
<summary>查看连接向导和离线项目</summary>

向导使用模拟连接状态。第二张图是无账号、无 Git 环境下实际运行的专注花园。

![首次使用可选择官方成员、打开项目或创建示例](docs/images/showcase/guide-zh.png)
![专注花园的交互预览，含计时器和任务列表](docs/images/showcase/garden-zh.png)

</details>

## 接入自己的 Agent

| 连接方式 | 能做什么 |
| --- | --- |
| **Codex、Claude Code、Gemini（Antigravity）、DeepSeek Harness（DSH）** | 使用各自的官方 CLI、工具和权限来规划、改文件、跑测试。[续接与运行中追加](docs/NATIVE_SESSIONS.md)取决于具体 CLI 和版本。 |
| **Kimi Code** | 通过官方 CLI 做只读咨询和复核。 |
| **千问、MiniMax、GLM、Grok、豆包** | 通过[内置云端 API](docs/MODELS.md#云端-api)对话、规划和评审。 |
| **Ollama、LM Studio、自定义 HTTPS API** | 默认只读。符合条件的独立模型经过[工具验证和项目授权](docs/MODELS.md#双引擎与项目授权)后，可以在隔离副本里改文件。 |

<details>
<summary><strong>登录、隐私与费用</strong></summary>

- Codex 使用 ChatGPT 账号。Claude Code 和 Gemini 按官方流程登录。首次安装 Antigravity 请按 Google 指引操作。Kimi Code 可能要求在授权网页输入一次性代码。
- DSH 使用单独计费的 DeepSeek API 密钥。确认配置后，密钥会**明文保存**在本机 DSH 配置中。[接入 DeepSeek](docs/GUIDE.md#接入-deepseek)
- 使用本地模型时，先启动 Ollama 或 LM Studio 服务，再到「账号」选择模型。自定义接口需要兼容 Chat Completions 的 HTTPS 基础地址、模型 ID 和密钥。
- 使用云端服务可能会把项目内容发给所选服务商，并产生费用。「仅本地」只把本项目的模型请求交给已核实的本地模型。「本地优先」允许云端接手。更新和连接检测仍可能联网。[了解模型派发范围](docs/MODELS.md#按项目决定推理位置)
- 请勿把密钥、密码或验证码贴进聊天。首次打开已有项目时，核对团队、权限、预算和导入资料。关闭连接会暂停本机各项目对该服务的新调用，已经发出的请求可能继续执行。

</details>

## 帮助与隐私

在提供「设置 → 路由与配置 → 帮助与反馈」的版本中，可以在本机预览和编辑反馈摘要，按需复制或另存文本。打开 GitHub 不会附带摘要，请只粘贴你愿意公开的内容。在「隐私与数据」里可以查看本机存储和允许清理的范围。

[报告故障](https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml) · [建议新功能](https://github.com/David131131/agent-hub/issues/new?template=feature_request.yml) · [私下报告安全问题](SECURITY.md) · [隐私说明](PRIVACY.md)

## 从源码运行

准备 Node.js 20 或更高版本和 npm，在仓库根目录运行以下命令。

```sh
npm ci
npm ci --prefix desktop
npm run desktop:web
```

浏览器演示使用示例数据。需要在 Electron 里使用本机项目和已配置的 Agent 时，把最后一条命令换成 `npm run desktop:dev`。

## 更多资料

- [使用指南](docs/GUIDE.md) · [交给负责人协调](docs/GUIDE.md#交给-lead-协调) · [用量与预算](docs/USAGE.md) · [权限](docs/GUIDE.md#在左下角选择-agent-权限)
- [多文件编辑器](docs/WORKSPACE.md) · [多媒体](docs/MULTIMODAL_WORKSPACE.md) · [验收](docs/VALIDATION.md) · [预览](docs/GUIDE.md#成果中心与试运行) · [项目记忆](docs/MEMORY.md)
- [命令行](docs/GUIDE.md#命令行版) · [接入自研工具](docs/GUIDE.md#接入自研工具) · [路线图](ROADMAP.md) · [版本记录](CHANGELOG.md) · [开发计划](docs/PLAN.md)

[参与贡献](CONTRIBUTING.md) · [社区行为规范](CODE_OF_CONDUCT.md) · [MIT 许可证](LICENSE) · [第三方声明](docs/THIRD_PARTY_NOTICES.md)
