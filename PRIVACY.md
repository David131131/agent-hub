# Privacy and data · 隐私与数据

[中文](#数据留在哪里)

This describes the **1.0.0-beta.2 source build**. Agent Hub has no automatic product analytics or feedback uploads. A desktop app, a provider CLI and a model service have different access to your data. Check the selected service's terms and retention settings before using private code.

## When information leaves this device

| Action | What happens |
| --- | --- |
| Open an existing project, search locally, browse history or try Focus Garden | The app can inspect files, Git state, local configuration and previous work. These actions do not request a model answer. Independent sign-in, quota or update checks can use the network. |
| Sign in or prepare a tool | The official client or browser talks to its provider. Tool preparation may download packages. A connection **test** sends a short request to the selected member and can use quota. |
| Send, approve a plan, review or request media | The selected providers may receive your prompt, relevant history, project instructions, enabled memory, file excerpts, checks and selected media. A native client may read more files with its tools or include its own history. A plan may involve several providers. |
| Approve a command, preview or debugger | Project code can access files and the network as your OS user. A Git copy isolates edits. It does not contain all process access. Inspect commands and trust the project before running it. |
| Check updates | The desktop app can contact GitHub for release metadata. The opt-in Beta channel includes previews. Downloading a build also contacts GitHub's release hosts. |
| Prepare feedback | The report is assembled locally. Opening a fixed link visits GitHub without the report. Copy, save and any subsequent submission are separate user actions. A clipboard or synced folder may be visible to other apps or devices. |

**Local only** limits the project's model routing to verified local models. **Prefer local** can fall back to a cloud service. Neither setting controls other projects, provider software, local servers that forward requests, update traffic or arbitrary project commands. Review the [connection and tool rules](docs/MODELS.md).

## Credentials and permissions

- Official clients manage their own sign-in and native permissions. A switch disables future use in Agent Hub. It leaves the client signed in, and an already sent request may finish. Log out with the provider to end that session.
- Agent Hub does not read Claude Code login credentials to poll subscription quota. Native execution and usage reported for actual tasks remain available. Other supported account checks can use provider clients.
- Desktop API connections use [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) for saved keys and refuse to save if the configured secure backend is unavailable. Connection settings such as endpoint and model are local metadata. The selected service receives the key to authenticate requests.
- **DSH is different.** Confirming its key setup writes a plaintext value in the provider's own configuration, normally `~/.dsh/.env` or a configured `DSH_HOME`. Other clients sharing that configuration are affected. Check [DSH setup](docs/GUIDE.md#接入-deepseek).
- Check the recipient, material, cost limit, write scope and approval policy before starting work. Editing a file and saving it writes to the selected original. Accepting reviewed changes or allowing in-place execution can also change it. A project copy and a local budget cannot guarantee sandboxing or cap the provider's bill.

## Storage and removal

| Location | What can remain |
| --- | --- |
| Project folder and its Git metadata | Saved files, accepted changes, project configuration, linked worktrees and your own commits. |
| `~/.agent-hub` on macOS or `%USERPROFILE%\.agent-hub` on Windows, unless `AGENT_HUB_HOME` overrides it | Configuration, connections, project history, memory, attachments, generated output, usage, logs, review metadata and worktrees. Treat the entire folder as private. |
| Packaged desktop profile, normally `~/Library/Application Support/Agent Hub` or `%APPDATA%\Agent Hub` | Preferences, recent diagnostic events, local indexes, caches and optional editor recovery. Recovery text, chat, logs and filenames can be readable as plain text. Development profiles can have a different name. |
| OS temporary storage, provider folders and chosen export destinations | Temporary previews, provider history, provider-managed credentials, saved reports and files. Removing the desktop app alone will not clear them. |

1. In **Settings → Routing & settings → Privacy & data**, request a local inventory. It is a bounded estimate covering recognized locations. Large folders, links, shared files, unsupported layouts, original projects and unverified items may be missing. Counts use logical file sizes.
2. Review one category at a time. A short-lived preview and a system confirmation are required. Only verified, rebuildable name indexes and unchanged copies from failed cleanup of finished previews in this app session qualify. For these copies, the app compares local file contents using in-memory checksums. If it cannot read or verify a file, the copy stays in place. Eligible previews move to Trash. A new launch cannot claim abandoned temporary folders. Active work and unsaved edits block cleanup. This action leaves project files, conversations, attachments, candidates and editor recovery intact.
3. Save or discard edits in the editor. Review pending work and release linked worktrees through the app before removing data. Close the app before backing up or removing its local profile. Back up project files and both data locations separately, then verify your backups. Moving a Git worktree out of its repository's control can break recovery.
4. Remove unused API connections, revoke credentials and sign out of each provider separately. Provider-side history, cloud copies, exports and backups have their own deletion procedures. For a shared device review those locations as well.

## Feedback

**Settings → Routing & settings → Help & feedback** prepares an editable summary. The allowlist covers the build version, platform family, CPU architecture, language, update channel and up to 12 recent issue categories, phases and exit codes. Event counts or runtime metadata may be processed locally. The app excludes raw messages, paths, command output, sign-in data, code, images and screenshots from this automatic summary. Review your edits and remove identifying information before sharing. The optional export creates a new text file. GitHub issues are public. Use [private reporting](SECURITY.md) for vulnerabilities.

## 数据留在哪里

本说明适用于 **1.0.0-beta.2 源码版**。应用不自动上报使用行为或反馈。请分别核对 Agent Hub、各家原生客户端和所选服务的权限及留存设置。

- **浏览与搜索**。打开项目时可以读取本地文件、Git 状态、配置和历史。搜索、浏览和「专注花园」示例无需模型回复。登录状态、额度和更新检查可能独立联网。
- **发送与执行**。连接测试会向所选成员发送简短请求，可能计费。发起任务、评审、协调或媒体创作时，相关服务可能收到要求、历史、项目说明、已启用的记忆、代码片段、检查结果和所选素材。原生客户端还可按权限使用工具读取文件或续接自己的上下文。多成员计划可能涉及多家服务。
- **本地与云端**。「仅本地」限制本项目的模型派发。「优先本地」允许回退云端。两者都无法限制本机服务转发、其他项目、工具安装、更新检查和项目命令。原生工具保留自己的权限。项目副本隔离文件修改，测试、预览和调试进程仍可能访问副本之外的文件和网络。
- **账号与密钥**。关闭成员会保留官方客户端的登录，已发送的请求可能继续。Agent Hub 不再为查询 Claude 订阅额度读取登录凭证，原生任务和 CLI 上报的用量仍可用。桌面 API 连接用系统安全存储保护密钥，保存时会核对可用性。服务地址、模型等元数据保存在本机。**DSH 单独配置**，确认后会在其配置文件中明文写入密钥，通常为 `~/.dsh/.env`，也可能使用 `DSH_HOME`。同一配置下的其他程序也会受影响。
- **写入与审批**。批准前核对接收成员、材料、费用限制、写入位置和权限。手动保存原文件、原目录执行及采纳候选都会修改原件。项目预算不能代替服务商的账单上限。

### 查看及移除

1. 在「设置 → 路由与配置 → 隐私与数据」主动统计。只统计可识别目录，结果按文件逻辑大小估算。大目录、链接、共享文件、原项目及归属不明的文件可能未计入。
2. 核对数量和大小，再在系统窗口确认。可清理已核验的文件名索引，也能将本次启动后自动清理失败、未变化且确已结束的试运行副本移至回收站。应用在本地读取这些副本并在内存中比对文件校验值。无法读取或核对时会保留副本。重新启动后不会凭目录名称认领旧副本。有活动工作或未保存编辑时暂停清理。此入口保留原项目、对话、附件、待审候选和编辑恢复副本。
3. 项目目录及 Git 元数据、`~/.agent-hub`（Windows 默认 `%USERPROFILE%\.agent-hub`，可由 `AGENT_HUB_HOME` 更改）以及桌面应用数据目录需要分别备份。安装版通常使用 `~/Library/Application Support/Agent Hub` 或 `%APPDATA%\Agent Hub`。对话、日志、素材、项目记忆、用量、工作副本和可选的编辑恢复内容都应按私人文件保管，其中可能有明文。
4. 先保存或放弃编辑，处理待审工作及关联的 Git 工作树，退出应用后再备份或移除本机数据。卸载应用可能留下资料。请分别移除 API 连接、在服务商处撤销密钥并退出登录，另行处理临时文件、导出、云端历史和备份。

### 主动反馈

在「设置 → 路由与配置 → 帮助与反馈」里可以预览、修改和复制摘要或另存为新的文本文件。自动摘要仅包括版本、系统类别、架构、语言、更新渠道，以及最近最多 12 条异常的类别、阶段和退出码。不会自动附上路径、源码、对话、登录信息、命令输出或截图。剪贴板和同步目录可能跨设备可见。打开固定的 GitHub 链接不会携带摘要，请自行决定公开内容。安全问题请[私下报告](SECURITY.md)。
