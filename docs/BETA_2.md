# Agent Hub 1.0.0-beta.2 · Community test notes

**Local preparation build, not publicly released.** A version in source or a screenshot is not a download announcement. [Stable downloads](https://github.com/David131131/agent-hub/releases/latest) and [all published releases](https://github.com/David131131/agent-hub/releases) are independent of this branch. Public feedback forms and links to these documents become available when the corresponding files are on the public default branch.

[中文与已知问题](#中文与已知问题) · [Volunteer test card](PILOT.md) · [First run](FIRST_RUN.md) · [Feedback and privacy](../PRIVACY.md) · [Security](../SECURITY.md) · [Changes](../CHANGELOG.md)

## What to try

1. Start with a disposable folder. Choose **Create sample project** and preview Focus Garden without a model account, or **Open existing project** for a folder you trust. Canceling the picker keeps the guide open.
2. If you choose to spend provider quota, connect one agent. Check the name and cost warning before **Test connection**. Request a small change in **Edit a copy**. For example, add a theme switch while keeping the timer and task list intact.
3. Ask the Lead for a plan or work directly with your chosen agent. Check the recipient, approval policy, limits and destination. Follow the task from the pixel studio. Try canceling a request once. Confirm that it stays canceled.
4. Preview the result, ask for one revision, inspect the diff, then accept only the changes you recognize. Reopen the project tomorrow and locate the same task and version.
5. Under **Settings → Routing & settings**, open **Help & feedback**. Edit or save the local summary. A GitHub link opens a separate page. Paste only what you want public. For sensitive reports use [private reporting](../SECURITY.md).

## Known limitations and recovery

- **Apple silicon Mac** is the first verification target. The local artifact is ad hoc signed. Developer ID signing, Apple notarization and a first launch on a separate Mac from a downloaded, quarantined artifact are outstanding. A local code signature check cannot verify publisher identity. If the OS blocks a package or the checksum differs, stop and verify the release. [Apple distribution guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
- **Windows 11 x64 is experimental.** An automated packaging script and [manual test checklist](WINDOWS.md) are available. Actual Windows installation, rollback, uninstall, notification delivery, tray, shortcuts and display scaling require a Windows run. Hidden renderer tests at simulated zoom do not establish OS compatibility. Intel Mac, Linux and Windows on Arm packages are outside this pilot.
- **Update channels** are in the lower-left update window. Stable is the default even for a manually installed preview. Beta opts into published Beta, RC and final builds. It looks at up to 30 entries from the [GitHub releases API](https://docs.github.com/en/rest/releases/releases). Drafts and unsupported tags are excluded. One-click updates require a matching ZIP and digest. Changing channels cancels the previous check and invalidates a staged download. Returning to Stable never forces a downgrade.
- **Back up first.** Save changes, stop tasks and previews, then quit the app. Keep a verified copy of the previous build, the project and both [local data locations](../PRIVACY.md#storage-and-removal). If an upgrade fails to start, verify which build reopened. If needed, quit and reinstall the previous verified build. Preserve newer data separately before restoring a matching backup. Avoid opening the same project from two versions at once.
- **Limited cleanup** is deliberate. Local sizes are partial. Index cleanup can make the next search slower. Only a finished preview whose automatic removal failed in the current process can be moved to Trash after approval. A changed or unrecognized directory is left alone.
- **Usage and access** depend on the provider. Task token totals can be partial or unavailable. Open Claude Code to inspect its remaining subscription allowance. Switching off an account does not log the official client out. A working copy does not sandbox commands.

## Compatibility evidence

Local check on 2026-12-29 · macOS arm64 · Electron 36.9.5. Versions below are observations on this machine. Offline checks use synthetic projects and responses. A version probe is not a successful sign-in. No real account, billing, provider outage, remote rate limit or live OAuth test is implied.

| Connection | Observed client | Scope and remaining checks |
| --- | --- | --- |
| Codex | `codex-cli 0.179.0` | Official process with local response fixtures. [Native work, session continuation, permissions, images and optional live input](NATIVE_SESSIONS.md). Live input is restricted to a verified client and a matching turn. Verify each additional platform or revision separately. |
| Claude Code | `2.1.353` | CLI present. Simulated process tests cover tool activity, session IDs, approval and cancellation. Real login, long tasks and production limits remain unverified. |
| Gemini / Antigravity | `agy 1.6.5` | CLI present. [Planning](GEMINI_PLANNING.md), media, denial and failure paths use local fixtures. Recheck with a real authorized account before making service claims. |
| DeepSeek Harness | `0.1.1-rc.2` | This locally detected version is too old. Upgrade before using DSH. Execution, continuation and failures have adapter tests. No live key tests. |
| Kimi Code | Not detected | Official text-only, read-only path for consultation, planning and review. Simulated responses only. |
| Ollama / LM Studio | No live server used | Local protocol fixtures. Verify the exact runtime, model and tool support separately. |
| Custom HTTPS / built-in cloud APIs | No live endpoint used | Simulated requests and errors. Built-in cloud members remain read-only. Hub tools require an eligible standalone model and explicit per-project permission. |

A failed native login never grants Hub tools. An unsupported live-input path can leave a draft for the next turn. Check the [model matrix](MODELS.md) and [validation limits](NATIVE_VALIDATION.md) before assigning work.

## Before inviting anyone

- [ ] Verify art and external contribution permissions against the [asset inventory](THIRD_PARTY_NOTICES.md). Keep third-party notices with the artifacts.
- [ ] Confirm that both language guides, known issues, the two issue forms and the private vulnerability channel work on the public repository. Test with a non-maintainer view. Do not send example submissions.
- [ ] Check a clean install, upgrade and recovery **per platform**, including a clean profile with no Node, Git, agent CLI or account. On Mac, check the downloaded disk image, publisher identity and notarization. On Windows, check paths containing spaces and Chinese characters, 125% and 150% scaling, notifications and uninstall retention.
- [ ] Verify each package's full build number, checksum, release notes and fallback download. Verify Stable never selects a prerelease and Beta never installs a lower version. Only after approval, publish a GitHub **Pre-release**, keeping the stable download intact.
- [ ] Confirm drafts, approvals, selected provider, old projects and pending work survive the upgrade. For failures, try cancel and restart. Check that nothing is silently sent twice. Resolve blocking problems before wider testing.

## Pilot design

Start with **8–12 volunteers for 3–5 days**, including new users and developers with existing official clients. If the first pilot is safe and useful, consider **30–50 testers for a week**. Wider promotion requires review of both rounds. No invitations or telemetry are triggered by this document.

Record only volunteered results. Use an anonymous participant code, build, platform, fresh or existing setup, chosen path, elapsed times, completion, blockers and optional comments on lead assignments, token use and the pixel studio. Keep successes, failures and unfinished attempts in the denominator for each applicable task. Separate offline sample users from people who elect to send a paid request. Report counts alongside percentages, including missing follow-ups.

| Goal for release review | Target |
| --- | --- |
| Independent installation among install attempts | ≥ 90% |
| First development request within five minutes of opening the downloaded package, including setup | ≥ 80% |
| First independent review and acceptance among development participants | ≥ 80% |
| Find yesterday's task within 30 seconds of reopening | ≥ 80% |
| Offline sample completion among users without accounts | ≥ 95% |

These are targets, not measured user outcomes. Pause the pilot for any unintended duplicate dispatch, unauthorized modification, lost data, material credential leak or blocking regression. Preserve a redacted reproducer, revert affected participants to verified builds and retest before resuming.

## 中文与已知问题

[可自行填写的试用记录卡](PILOT.md#试用记录卡) · [安装与首次使用](FIRST_RUN.md#首次使用)

**当前为本机公测准备版，尚未对外发布。** [稳定版下载](https://github.com/David131131/agent-hub/releases/latest)保持原入口。新反馈模板和本说明需要同步到公开默认分支后才能在线使用。

1. 在可信目录里选择「创建示例项目」，无账号即可体验「专注花园」。也可从向导直接「打开已有项目」，取消选择会回到向导。
2. 愿意使用服务商额度时，选择一名成员，核对接收方后测试连接。让成员在副本里增加一个深色开关，保持计时器和任务列表的状态。
3. 独立工作或请负责人分工，先核对成员、权限、限额和写入位置。从像素工位进入原任务，试一次取消，确保没有重新派发。
4. 预览后提出一次修改意见，再核对差异并采纳。第二天打开应用，找回同一任务和版本。
5. 在「设置 → 路由与配置 → 帮助与反馈」预览并编辑本机摘要。打开 GitHub 不会带上内容。只粘贴愿意公开的信息。涉及凭证或越权时请[私下报告](../SECURITY.md)。

### 安装、升级与回退

- 优先验证 Apple 芯片 Mac。本机构建为临时签名，仍需 Developer ID 签名、Apple 公证和独立设备下载首启验证。遇到系统拦截或校验值不一致时停止安装，先核对来源。
- Windows 11 x64 为实验性支持。还需在 Windows 实机验证安装、中文与空格路径、升级、卸载、托盘、系统通知、快捷键及显示缩放。详见 [Windows 清单](WINDOWS.md)。
- 左下角更新窗口默认选择正式渠道。用户可主动选择 Beta，接收测试版、RC 和正式版。退出后不会自动降级。若无匹配当前系统和架构且带摘要的 ZIP，请核对发布说明后再决定是否手动安装。
- 升级前保存文件，停止任务和试运行，退出后分别备份旧应用、项目及[两处本机数据](../PRIVACY.md#查看及移除)。启动失败时先确认当前打开的版本。需要手动回退时保留新版资料，再换回已核验的旧包和匹配的备份。不要用两个版本同时打开同一项目。
- 存储统计有范围与时间上限。只可清理已核验的文件名索引，以及本次启动后自动清理失败且未变更的已结束试运行副本。对话、附件、草稿、原项目和候选工作树受到保护。

### 原生能力与测试范围

上方[兼容性表](#compatibility-evidence)列出本机在 2026-12-29 检测到的客户端和证据范围。Codex 0.179.0 用官方进程连接本机模拟服务。Claude Code 2.1.353 和 Antigravity 1.6.5 仅检测版本，功能测试使用模拟进程。本机 DSH 0.1.1-rc.2 过旧，Kimi 未检测到。本地与自定义接口使用模拟服务。以上记录不代表实际账号登录或计费测试。

各厂商原生入口继续使用原有工具、会话和审批。Kimi 仍限文字只读。仅符合条件的独立模型能在逐项目授权后使用 Hub 工具。Claude 剩余订阅额度请到官方客户端查看。原生任务仍保留客户端实际报告的用量。

### 公测前的决定

先核对[素材与许可](THIRD_PARTY_NOTICES.md)、公开文档与私密报告入口、分平台安装和回退、新旧项目及未完成任务的恢复，再单独决定是否发布预发布包。首轮拟邀请 8–12 人试用 3–5 天。通过后再考虑 30–50 人的一周测试。没有后台行为追踪。

按平台、首次环境和既有环境分别统计，保留成功、失败、未完成和失访人数。目标为独立安装至少 90%，五分钟内发出首次开发需求、独立审阅采纳、次日 30 秒找回任务分别至少 80%，无账号体验示例至少 95%。这些是验收目标，尚无真实用户样本。意外重复派发、未授权写入、数据丢失、严重凭证泄漏或阻塞故障出现一次就暂停，完成回退和复验后再决定是否继续。
