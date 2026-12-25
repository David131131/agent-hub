# Agent Hub

在一个桌面应用里使用 Codex、Claude Code、Gemini、DeepSeek、Kimi Code 和本地模型。你可以让本地模型先做分析，也可以确认计划后，交给执行成员改文件、跑测试。打开看板就能跟踪进度、查看成果。

**[下载最新桌面版](https://github.com/David131131/agent-hub/releases/latest)** · [接入自己的 Agent](#接入自己的-agent) · [第一次使用](#第一次使用) · [详细指南](docs/GUIDE.md)

**v0.8.7 开发版**在「账号 → 官方 Agent」提供连接开关。点击开关即可检查安装与登录状态，按提示在系统浏览器完成授权。只有点击「开始测试」才会发送测试消息。[了解各家连接方式](docs/GUIDE.md#账号与额度说明)。

你还可以从一段[工作会话邀请另一位成员](docs/GUIDE.md#邀请另一位成员协作)。例如，让两个 Codex 会话分别写功能和测试，再把选中的差异交给 Gemini 独立评审。各家原生 Agent 使用自己的 CLI 和工具。两份改动可以先组合、检查与预览，确认采纳后才更新项目。

## 下载与安装

直接下载安装包即可，无需克隆仓库、编译源码或手动安装 Node.js。首次打开后，按向导连接自己的账号。

| 你的电脑 | v0.8.2 直接下载 | 安装方法 |
| --- | --- | --- |
| Mac（Apple 芯片） | [下载 DMG](https://github.com/David131131/agent-hub/releases/download/v0.8.2/Agent-Hub-0.8.2-mac-arm64.dmg) | 打开 DMG，将 Agent Hub 拖到「应用程序」。 |
| Windows 11 x64（测试版） | [下载安装程序](https://github.com/David131131/agent-hub/releases/download/v0.8.2/Agent-Hub-0.8.2-win-x64-Setup.exe) · [免安装 ZIP](https://github.com/David131131/agent-hub/releases/download/v0.8.2/Agent-Hub-0.8.2-win-x64.zip) | 运行安装程序，或完整解压 ZIP 后打开 `Agent Hub.exe`。 |

在[发布页](https://github.com/David131131/agent-hub/releases/latest)下载时，请在 **Assets** 中选择对应的安装包。`Source code` 是源码。Mac 版尚未通过 Apple 公证，Windows 版尚未签名，请核对下载来源和同一版本的 `SHA256SUMS`。

**v0.8.2** 新增成果中心与受管试运行、网页验收与自动复验、可选 Hub worker 双引擎协作、桌面应用验收与人工接管，以及从验收失败到隔离修复与版本绑定重测的完整闭环。同时延续 `v0.7.2` 的任务控制、Vite 开发预览及 12 位像素角色。

旧项目首次打开时，请核对资料导入提示，并在发消息前确认项目团队、预算和「仅本地」设置。

## 接入自己的 Agent

首次打开会出现连接向导。以后可以从左侧「账号」管理连接，或重新打开向导。下面是 v0.8.7 开发版的步骤，旧版安装包的按钮可能不同。

1. **选中一个 Agent 并打开开关**。已安装且登录的账号可以直接使用。
2. **按提示连接**。安装官方工具需要你确认。需要登录时，在系统浏览器完成授权，再回到 Agent Hub 查看状态。Gemini 首次安装请按 Google 官方指南操作。
3. **单独测试**。点击该成员的「测试连接」，核对目标后点「开始测试」。这条请求可能消耗额度。成功后点「开始使用」或「进入对话」。

关闭开关会暂停这台电脑上所有项目对该服务的新调用和额度刷新。已发出的请求可能继续执行。账号登录、项目团队和已有会话都会保留。

| 选择哪个 Agent | 如何连接 |
| --- | --- |
| Codex | 选择「用 ChatGPT 登录」，使用自己的 ChatGPT 账号。 |
| Claude Code | 在浏览器中完成 Claude 官方登录。 |
| Gemini（Antigravity） | 按官方指南安装 Antigravity，再通过浏览器登录 Google 账号。 |
| DeepSeek Harness（DSH） | 点「配置密钥」并确认将密钥明文保存到本机 DSH 用户目录。[查看详细步骤](docs/GUIDE.md#接入-deepseek) |
| Kimi Code | 在向导中安装新版 Kimi Code，在官方网页授权。若显示一次性代码，请在授权页输入。 |
| 千问、MiniMax、GLM、Grok、豆包 | 在「账号 → 云端 API」选择服务商和区域，填写模型 ID 和对应的标准 API 密钥，保存后单独测试。[连接说明](docs/MODELS.md#云端-api) |
| Ollama / LM Studio | 在本机启动服务，进入「账号 → 本地模型」检测连接，选择并测试模型。 |
| 自定义 API | 在「账号 → 自定义 API」填写兼容 Chat Completions 的 HTTPS 基础地址、模型 ID 和密钥。 |

在「团队」中勾选成员并指定负责人。Codex、Claude Code、Gemini 和 DSH 继续使用各自的官方工具。Kimi Code 和内置云端 API 保留只读角色。通过 Ollama、LM Studio 或自定义 API 连接没有自家 Agent 的独立模型后，可以在桌面端项目团队里[验证并启用 Hub 工具](docs/MODELS.md#双引擎与项目授权)，让它在隔离副本中修改文件、运行检查，最后由你审阅。

测试模型会发送一次简短请求，可能消耗少量额度。DeepSeek API、云端 API 和自定义接口可能单独计费。请勿把密码、验证码或密钥发到聊天里。

## 第一次使用

1. 在「新建 / 导入项目」中填写项目名。目录留空即可新建，也可以选择已有的本地文件夹。以后点左侧「我的项目」旁的 **＋** 就能添加项目。
2. 打开右上角 **「团队」**，勾选刚连接的 Agent，把它设为「负责人 · Lead」。只用一个账号时，取消勾选其他成员，再点「保存团队」。
3. 在对话里试试下面这条需求。

   > 帮我做一个个人主页，包含自我介绍、三个作品和联系方式。用一个可以直接打开的 HTML 文件实现，先给我看计划。

4. 检查计划和分工，点 **「执行计划」**。在「看板」查看进度。遇到需要你选择或补充资料的地方，回到对话回答即可。
5. 完成后点 **「查看成果」**。如果显示「等待你采纳」，点「审阅改动」，确认后再点「采纳全部改动」。原目录模式会直接修改文件。

### 只有一个账号，也能分工吗？

可以。在「团队 → 添加成员」中选择 Codex，分别添加「后端」和「测试」。展开「按任务类型指定优先成员」，指定各自的任务，再点「保存团队」。两个成员使用独立会话，共享账号额度。

如果你想接入列表之外的自研 Agent，目前需要编写适配器。详见[接入自研工具](docs/GUIDE.md#接入自研工具)。

## 更多帮助

- [Windows 安装与常见问题](docs/WINDOWS.md) · [账号与额度](docs/GUIDE.md#账号与额度说明) · [用量与预算](docs/USAGE.md) · [项目记忆与存储管理](docs/MEMORY.md) · [权限设置](docs/GUIDE.md#在左下角选择-agent-权限)
- [团队与并行工作](docs/GUIDE.md#项目团队与并行工作) · [附件与媒体创作](docs/GUIDE.md#发送附件与创作媒体) · [审阅与回滚](docs/GUIDE.md#审阅改动与回滚) · [桌面验收与人工接管](docs/GUIDE.md#桌面验收与人工接管)
- [命令行用法](docs/GUIDE.md#命令行版) · [配置文件](docs/GUIDE.md#配置) · [从源码运行](docs/GUIDE.md#从源码运行) · [开发计划](docs/PLAN.md)
