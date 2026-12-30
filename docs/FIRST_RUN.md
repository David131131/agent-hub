# Agent Hub · First run / 首次使用

[中文说明](#首次使用) · [Volunteer test card](PILOT.md) · [试用记录卡](PILOT.md#试用记录卡) · [邀请测试记录](#邀请测试记录)

The guide first appeared in the 0.9.19 source tree. In [Beta 2](BETA_2.md) you can also choose **Open existing project** directly in the guide. Canceling the folder picker keeps the guide open. Downloaded builds may have different controls.

## Install

- **Apple silicon Mac**. Open the DMG and drag **Agent Hub** into **Applications**. For a ZIP, extract the app first. Eject the disk image and open the copy in Applications. The Mac package uses an ad hoc signature. If macOS blocks it, verify the package source and checksum before proceeding.
- **Windows 11 x64**. Run the per-user installer or fully extract the portable ZIP to its own writable local folder. Keep projects separate. See the [Windows guide](WINDOWS.md) for verification and upgrade steps. Windows test builds may show an unknown publisher warning.
- Check for a matching release and checksum before installing a downloaded build. Stop if they disagree. Avoid running different copies together. The packaged app includes a fallback Node.js and npm runtime. The tools needed by individual projects can differ.

## Try Focus Garden

1. Choose **Create sample project** in the guide or the new project dialog. Choose a writable location outside existing Git repositories. Agent Hub creates a new `Agent-Hub-Starter` folder, adding a number if the name is taken. When Git is available it tries to create an initial commit.
2. Select **Preview sample**. Enable interaction in the preview to start the timer or add a task. Reloading resets the demo state. **Edit styles** opens the stylesheet. You can use these steps offline without an account, dependency installation or model requests.
3. Open the connection guide and select one agent. Check the tool and sign-in status, then follow the prompts. Installation and sign-in may need the network. For Gemini, follow Google's Antigravity guide. Some providers use a browser, a device code or an API key. Never paste credentials into chat or a bug report.
4. **Test connection** asks before sending a short request to the selected member. It may consume quota. A detected tool or sign-in alone does not complete this test. If needed, set the tested agent as the sample lead. This choice applies to the sample.
5. Fill in the sample request, review the draft and select **Send** when ready. A read-only agent can explain the sample. Choose a development-capable member for a code change. Review the plan, permissions and changed files before accepting.

## Recover or uninstall

If a check stalls, return to the connection guide and retry. Expand the environment check for Git, Node.js, npm and local storage. Without Git, the preview and editor still work. If the bundled runtime cannot be prepared, check free space and folder permissions, then reinstall the complete matching package if needed. If the app fails to open the newly created sample, import the folder you just created.

Save edits, stop tasks and quit before replacing the app. To uninstall, disable launch at login and quit. Move the Mac app to Trash, use Windows **Installed apps**, or remove the extracted portable folder after moving personal files out. Separate projects, settings, history and provider credentials can remain. Sign out of each provider before handing over a computer. The default Hub data folder is `~/.agent-hub` or `%USERPROFILE%\.agent-hub`. Back it up before changing it.

## 首次使用

引导从 0.9.19 源码版开始提供。[Beta 2](BETA_2.md)还可在引导中直接选择「打开已有项目」，取消选择会留在引导页。公开下载的旧版本可能没有这些入口。下载后先核对版本、来源和对应的校验值，校验不符请停止安装。

- **Apple 芯片 Mac**。打开 DMG，把 Agent Hub 拖到「应用程序」。使用 ZIP 时先解压。推出磁盘映像后，再从「应用程序」启动。本地构建使用临时签名，遇到系统拦截请先确认来源。
- **Windows 11 x64**。使用当前用户安装程序，或将便携包完整解压到独立的本机可写目录。测试包可能提示发布者未知。项目放在应用目录之外。详见 [Windows 指南](WINDOWS.md)。
- 不要同时运行多个版本。安装包带有备用的 Node.js 和 npm。不同项目可能还需要其他运行环境。

### 先体验一个项目

1. 在连接向导或「新建或导入项目」里点「创建示例项目」，选择已有 Git 仓库之外的本机目录。应用会新建 `Agent-Hub-Starter` 文件夹，重名时自动编号。Git 可用时会尝试提交初始版本。
2. 在「专注花园」点「预览示例」，开启交互后可以启动计时器、添加任务。刷新会重置演示状态。点「编辑样式」可打开样式文件。以上体验无需账号、安装项目依赖或调用模型。
3. 从「连接 Agent」或「模型与连接」里的「连接向导」选择一位成员，根据提示准备官方工具、登录或配置密钥。安装和登录可能需要联网。Gemini 的安装入口打开 Google 的 Antigravity 官方指南。请勿把密钥或设备码发到对话或问题反馈中。
4. 确认「测试连接」后，只有选定的成员会收到测试请求，可能消耗额度。本机检测不会发模型消息。需要时，可将刚验证的成员设为示例负责人，其他项目的默认团队不变。
5. 点「填入示例需求」，核对草稿再发送。只读成员可以解释代码，修改项目请选择支持开发的成员。执行和采纳前分别核对计划、权限和实际改动。

### 遇到问题

检测超时可在向导重试。展开环境检测，核对 Git、Node.js、npm 与数据目录。没有 Git 仍可以预览和编辑，启用副本开发前请按说明准备 Git。内置环境准备失败时，先检查磁盘空间和目录权限，必要时重新安装完整应用。已创建的示例若未自动打开，可手动导入刚生成的文件夹。

升级前先保存编辑、停止任务并退出。卸载前先关闭登录启动，退出后将 Mac 应用移到废纸篓，或在 Windows 的「已安装的应用」卸载。便携版先移出私人文件再移除解压目录。独立项目、设置、对话和服务商登录可能继续保留。移交电脑前请分别注销。默认数据目录为 `~/.agent-hub` 或 `%USERPROFILE%\.agent-hub`，更改前请先备份。

## 邀请测试记录

邀请从未使用过 Agent Hub 的开发者，在没有旁人指导的情况下完成第一次体验。目标是从打开已下载的安装包到发出第一条开发需求不超过五分钟。计时包括安装、工具准备、登录和确认。分别记录已有工具和全新设备，保留未完成的样本。单独记录无账号的首次交互时间。

| 验证点 | 记录内容 |
| --- | --- |
| 首次使用 | 操作系统、架构、版本、语言、已有工具、各步骤耗时、第一次需要帮助的位置 |
| 中断后重试 | 取消授权、网络断开、缺 Git、目录不可写或同名时，用户能否找到下一步 |
| 真实工作 | 是否选对负责人，首次调用有无意外费用，原生工具与会话能否持续使用，次日是否能找回项目 |
| 升级和卸载 | 旧版项目、团队、历史和未保存编辑的处理，安装失败后能否继续使用旧版 |

记录失败时只保留复现步骤、预期与实际结果。截图请遮盖账号、文件路径、密钥、设备码、私有源码和对话。自动化测试使用模拟账号，耗时不能代替真人首次使用数据。
