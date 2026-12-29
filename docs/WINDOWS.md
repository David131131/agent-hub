# Agent Hub Windows 测试版

首发面向 Windows 11 x64，使用原生 PowerShell。Windows 10、ARM64、WSL 内安装的 CLI 和网络共享目录暂未纳入支持范围。

## 下载安装

1. 从 [GitHub Releases](https://github.com/David131131/agent-hub/releases) 选择同一版本的 `-win-x64-Setup.exe` 和 `SHA256SUMS`。需要免安装时可选 `-win-x64.zip`。
2. 在下载目录打开 PowerShell，核对下载包的哈希值与发布页、`SHA256SUMS` 中同名文件一致。若校验不符请停止安装。当前 Windows 包尚未签名，系统可能提示无法识别发布者。
3. 运行 EXE，保留当前用户的默认安装位置即可。ZIP 请完整解压到独立、可写的本地目录，再打开 `Agent Hub.exe`。两种方式共用同一用户的配置，请避免同时启动多个版本。

```powershell
Get-FileHash .\Agent-Hub-*-win-x64* -Algorithm SHA256
Get-Content .\SHA256SUMS
```

## 首次连接

- 在「账号」检查 Node.js 和 npm。缺少可用环境时，应用会从安装包解压校验过的 Windows 版本到 `%APPDATA%\Agent Hub\runtime`。应用内安装的 Codex 位于同级 `tools` 目录。首次安装官方 CLI 和登录仍需要网络。
- 需要在项目中并行修改、审阅和撤销时，先通过向导安装 Git for Windows，再点「重新检测」。没有 winget 时会打开 Git 下载页。安装在自定义目录时请将 Git 的 cmd 目录加入 PATH，再重启应用。
- 在 v0.9.19 [连接向导](FIRST_RUN.md)中选一名成员，按提示准备官方工具和账号，再明确确认「测试连接」。检测本机状态不会发模型消息，测试连接会发送一条简短请求，可能消耗额度。Gemini 的安装入口打开官方指南。登录方式和可用功能取决于所选成员。
- 也可以点击「创建示例项目」，选择已有 Git 仓库之外的本机文件夹。没有账号或 Git 时仍能预览和编辑示例。
- 应用只调用本机工具，不自动放宽代理的权限或系统执行策略。Claude 的编辑权限和 Git 副本不能替代操作系统沙盒。仅在信任项目及其脚本时允许执行命令。
- 自定义命令支持绝对路径下的 `.exe` 或 Node.js 入口文件。常用 npm 启动脚本会解析到对应的 JS 入口。任意批处理文件、PowerShell 脚本和整段 shell 表达式不能直接填到程序路径里。

## 日常操作

用 `Ctrl+1` 至 `Ctrl+5` 切换页面，`Ctrl+K` 查找对话。任务执行时可在任务栏查看进度。关闭窗口后，运行中的任务留在托盘，点击图标即可恢复。要退出应用，请从托盘菜单选择退出。完成、失败和需要确认时会发出系统通知，实际展示取决于 Windows 通知设置。可从交付报告定位成果文件，在记事本中打开已交付的文本。

项目与对话保存在用户目录，默认数据目录为 `%USERPROFILE%\.agent-hub`。卸载不会主动删除项目或历史。可在侧栏版本号处检查更新，更新器只读取正式版的 Windows x64 ZIP。校验大小、SHA-256、目录结构、版本及架构后，等任务结束并处理未保存的草稿再重启。如果文件占用或新进程过早退出，更新助手会尝试恢复原版本。安装目录不可写时请使用新版安装程序。

## 构建与验收

在 Windows x64 上安装 Node.js 24、npm 和 Git，使用系统 PowerShell 与 .NET Framework 编译器。在仓库根目录执行以下命令。

```powershell
npm ci
npm ci --prefix desktop
npm ci --prefix desktop/windows
npm run desktop:package:win
```

构建脚本按 `desktop/node-runtime.json` 校验 Node.js 官方 ZIP。可通过 `AGENT_HUB_NODE_ARCHIVE` 指定已有的同版 ZIP。产物位于 `dist`。

[Desktop 工作流](../.github/workflows/desktop.yml) 在 Windows x64 和 Apple 芯片 Mac 上分别构建。版本标签必须与两端 package.json 的版本一致，形如 `v0.4.0-beta.3`。两边验证通过后生成 GitHub Release 草稿和 SHA256SUMS，测试版与正式版分开发布。测试不使用个人账号或真实模型额度。

正式发布前仍需在 Windows 11 桌面验证以下场景。

- [ ] 全新普通用户安装，缺少 Git 和 Node.js 时完成向导。逐个使用三家真实账号完成登录、连接、读取额度、对话和注销。
- [ ] 在路径含空格和中文的项目中创建并行任务，检查分支合并、停止、预览、审阅、撤销和重开会话。
- [ ] 浅色与深色、125% 和 150% 缩放下检查主窗口、托盘、通知跳转、快捷键和系统文件关联。
- [ ] 从上一个测试包升级并重启，核对项目、对话和团队选择。确认任务运行及有未保存内容时不会直接安装。
