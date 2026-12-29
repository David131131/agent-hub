# Agent Hub 1.0.0-beta.1 · 日常开发

[English walkthrough](#everyday-development) · [首次使用](FIRST_RUN.md) · [编辑和恢复](WORKSPACE.md) · [原生会话](NATIVE_SESSIONS.md)

这是一份本地测试版的说明。先用独立项目熟悉操作。只有明确发送任务、测试连接或授权执行等操作才可能使用成员额度。查看记录、打开预览、填写草稿和重启恢复本身不会增加模型请求。交互预览会运行项目代码，请只对可信内容开启。

## 第一天，交付一个小改动

1. **建立基线。** 在引导里创建「专注花园」。未连接成员也能预览和编辑。开启交互，启动计时器，添加一件任务。关闭或刷新示例页面会重置演示数据。
2. **选一种做法。** 改一个功能，点像素成员或「新建会话」，选择能开发的成员和「修改副本」。可以试试「增加深浅主题切换，保留倒计时和任务列表」。只想问意见，选择「单独讨论」。需要团队分工，再交给负责人确认任务、预算和范围。
3. **核对版本。** 顶栏显示当前成员和工作状态。在聊天中打开候选预览，切换主题两次，再换到手机宽度。确认倒计时继续、刚才添加的任务还在。检查通过只适用于它标明的版本。没有可执行检查时，请手动验证。
4. **给出反馈。** 在预览中点「附到聊天」，确认目标成员和版本，再填写「在手机宽度下加大按钮点击区域」。也可以选择一段文件、差异或失败输出，追加到已有草稿。发送前先检查是否含有私人信息。旧版本过期后需要重新选择材料。
5. **决定是否采纳。** 审阅改动并确认采纳。原项目只在采纳成功后更新。遇到外部编辑或版本冲突时，先保留两份内容再对照。撤销也会重新核对版本。原会话下方可以留本机备注。

## 第二天，接着做

- 打开项目，核对上次的工作、成员和版本。正在执行、等待授权、排队或中断的任务各有提示。点像素工位或待处理提醒可定位对应工作。过期提醒会说明原因。
- 用「项目管理 → 只看等我处理」查找需要决定的项目，可叠加名称或路径搜索。两个项目同名时看上级目录。刷新失败或只读到部分记录时，请重试，或直接打开项目核对。
- 在「历史运行记录」里，单成员任务显示实际成员和版本编号。「已有后续版本」的记录仍可查看差异。无法核实为最新版本时，请回到原工作会话。不要把旧版的检查结果当成新版的验收结论。
- 待审候选仍可在原工作会话内继续。原生续接以成员回执为准。已采纳、已撤销或已放弃时，选「基于当前项目继续」可为原成员新建独立草稿。默认不带备注、附件、旧副本或原生线程。需要那条备注时勾选「一并复制这条备注」。可以接着写「记住主题选择，下次打开沿用」。
- 成员绑定无法确认时，先核对配置再选人。切换成员不会转移其他人的原生会话。执行中追加、只读权限、工具和协助仍按各家原生能力处理。
- 开启本机编辑恢复后，可记住上次查看的项目文件，最多保留七天。恢复信息只指向原路径与版本。未保存的正文副本会以明文保留在本机，机密项目建议关闭。清理搜索索引会保留恢复副本。

## Everyday development

**On day one**, create Focus Garden and try the interactive preview. Start its timer and add a task. The sample resets on reload. Open a capable member from the pixel studio, choose to edit a copy, and ask for a theme switch. A discussion works for a second opinion. Use the Lead for a plan involving several members.

Open the candidate from chat. Toggle the theme twice, switch to phone width and check that the timer and task survive. Attach a screenshot to the intended conversation and ask for a larger tap target. You can also select a file excerpt, diff or failed check. Check the recipient, revision and sensitive details before sending. In the project history, check the member and revision. An earlier result is still available for comparison. Return to the work session if the current revision cannot be verified. Review the latest changes and their checks before accepting them. If a file changed outside the app, keep both copies and compare the changes.

**On day two**, reopen the project. Check the member and revision in the workbench. Look for **Needs my attention** in project management or open a raised hand in the studio. If a reminder is out of date, use the project history. Pending work can continue on its candidate. Native resume depends on a verified receipt.

After adoption, undo or discard, **Continue in this project** prepares a fresh draft for the same member. Select the note explicitly if you want to include it. The previous thread, attachments and checkout stay separate. Try asking the member to remember the theme on the next visit. Returning to a task, inspecting a result or drafting feedback makes no model call. Sending and testing a connection can use quota. Run interactive previews only for trusted code.

## 本地升级与回退 / Local upgrade and rollback

1. 保存编辑、结束工作并完全退出。保留旧应用、项目及本机资料的单独备份。默认项目记录目录为 `~/.agent-hub`，设置过 `AGENT_HUB_HOME` 时以实际目录为准。Mac 的桌面资料通常在 `~/Library/Application Support/Agent Hub`。备份可能含有私密内容，请妥善保管。
2. 测试版通过明确选择的本地包安装。校验版本、来源和签名。应用内更新只读取正式版。macOS 系统信息可能显示 `1.0.0`，请在应用内核对完整的 `1.0.0-beta.1`。旧版和新版不要同时使用同一资料目录。
3. 回退时，保留测试期间新增的工作与资料。完全退出，恢复原应用，核对项目和草稿。如确需恢复旧资料，请在另一份副本上核对后再切换。恢复应用本身不会撤销已经采纳的代码。

Save edits, finish work and quit. Keep separate backups of the previous app, project and both data locations above. Verify the package and open only one version at a time. Updates in the app track stable releases. Confirm the complete beta version inside the app. For rollback, preserve new changes before restoring the previous app. Check projects and drafts before considering a separate data restore. Replacing the app leaves accepted code in place.

macOS 的[显示版本](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleshortversionstring)和[构建号](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleversion)使用数字。1.0 测试系列按 `0.98.N`、`0.99.N` 和正式版 `1.0.0` 排序，分别对应 beta、rc 和正式版。[Electron 读取应用清单版本](https://www.electronjs.org/docs/latest/api/app#appgetversion)，本地包的清单保留完整后缀。

## 复验与邀请条件

- 在 macOS 构建后运行 `node desktop/test/dailyBeta.mjs`，可选 `--shots=/path/to/output`。使用临时 Git 项目、模拟成员、实际桌面端和两次启动。测试覆盖交互预览、同名项目过滤和置顶、截图交接、旧版拒绝、采纳和次日草稿。
- 本机已有 Codex CLI 0.179.0 时，可运行 `AGENT_HUB_TEST_CODEX_LOOPBACK=1 node desktop/test/dailyBeta.mjs`。测试使用临时 HOME、模拟登录状态和本机固定响应。CLI 执行真实的工具修改，第二轮需要包含上一轮内容和实际截图。计量值为夹具给定，不能用于推算费用。其他厂商及真实账号请单独标明验证范围。
- 扩大邀请前，逐平台核对来源、签名、公证或发布者提示、完整安装、升级、回退与卸载。Windows 11 x64 需按[真机清单](WINDOWS.md)另验。核对项目、依赖和素材的分发许可及可选额度读取设置。只分享人工审阅过的脱敏记录。
- 首轮建议 8–12 人，记录是否能在五分钟内发出第一项真实开发需求、独立判断采纳结果、次日在三十秒内找到原任务并起草。每项给出分子和分母，未回访单列。目标为每项至少 80%。一旦发现误发、重复计量、授权越界或数据损失，暂停扩大邀请并复验。
