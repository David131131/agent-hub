# Contributing to Agent Hub · 参与贡献

English and Simplified Chinese are both welcome. You can help by testing a sample project, improving a translation or fixing a reproducible bug.

欢迎使用中文或英文。试用示例项目、修正文案、提交可复现的问题或代码改动都能帮助项目。

## Report a problem · 反馈问题

1. Check [known issues](docs/BETA_2.md) and [existing reports](https://github.com/David131131/agent-hub/issues). Use the [bug form](https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml) for a failure or the [feature form](https://github.com/David131131/agent-hub/issues/new?template=feature_request.yml) for a workflow idea.
2. Include the exact version, platform, smallest example, expected outcome and what happened. Try reproducing with [Focus Garden](docs/FIRST_RUN.md). Note whether the agent was simulated or connected.
3. Review every attachment. Remove paths, account names, keys, device codes, private code, logs and conversation text. Follow [SECURITY.md](SECURITY.md) for private vulnerability reports.

先查看[已知问题](docs/BETA_2.md)和已有反馈。可在[故障表单](https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml)中附上版本、平台、复现步骤、预期与实际结果，或提交[功能建议](https://github.com/David131131/agent-hub/issues/new?template=feature_request.yml)。尽量用[专注花园](docs/FIRST_RUN.md)复现，并注明使用模拟成员还是真实连接。检查文字和附件，移除路径、账号、密钥、设备码、私有代码、日志和聊天记录。漏洞请按[安全说明](SECURITY.md)私下报告。

## Develop locally · 本地开发

Use Node.js 20+ and npm. Start on a topic branch. The browser demo uses sample data. Electron can access real projects and configured accounts, so use a separate test environment and disposable files.

使用 Node.js 20 以上版本和 npm，在独立分支开发。浏览器演示使用示例数据。Electron 可以访问本机项目和已配置的账号，请用独立测试环境和临时项目。

```sh
npm ci
npm ci --prefix desktop
npm run desktop:web
```

- `src/core/` handles agent adapters, planning and execution. Keep native tools, session continuity, permission checks and independent cancellation intact.
- `desktop/electron/` owns desktop access and IPC validation. Keep credentials, arbitrary paths and system operations out of the renderer.
- `desktop/src/` holds the React UI, shared types and translations. Use `tr()` for application text and include English strings. Leave user text unchanged.

核心适配与调度在 `src/core/`，请保留各家原生工具、会话、审批和独立停止能力。由 `desktop/electron/` 校验 IPC 并处理系统访问，避免把凭证或任意文件操作暴露给渲染进程。桌面界面和翻译在 `desktop/src/`。应用文案用 `tr()` 并补充英文，保留用户原文。

## Check your change · 验证改动

Start with a focused regression test. Use local fixtures and simulated accounts by default. Avoid requests that use real credentials, spend quota or modify personal projects.

先补对应的回归用例，优先使用本地夹具与模拟账号，避免真实授权、消耗额度或改动个人项目。按改动范围运行以下检查。

```sh
npm run typecheck
npm run typecheck --prefix desktop
npm test -- --testTimeout=60000
npm run build
npm run desktop:build
```

For the community settings, guide and studio, run the hidden Electron fixture after building the desktop renderer.

社区设置、引导和像素工位的改动，可在构建桌面端后运行隐藏窗口回归。

```sh
desktop/node_modules/.bin/electron desktop/test/communityBetaUI.electron.cjs
```

### Upgrade and rollback on a Mac · 在 Mac 上验证升级与回退

Use only two local builds you trust. Set `OLD` and `NEW` to their respective `.app/Contents/Resources` directories. Each command uses a separate temporary profile, a sample Git project and a simulated agent. The second launch must recover the adopted version, member and unsent draft without another dispatch. This exercises application resources with the local Electron runtime. Verify installation, signing and system prompts separately.

只使用已核验的两个本地版本，将 `OLD` 和 `NEW` 分别设为它们的 `.app/Contents/Resources` 目录。每条命令都会新建独立临时资料、示例 Git 项目和模拟成员。第二次启动应恢复已采纳版本、成员和未发送的草稿，不得重复派发。此测试使用本地 Electron 加载应用资源，安装流程、签名和系统弹窗需单独核验。

```sh
node desktop/test/dailyBeta.mjs "--initial-resources=$OLD" "--resources=$NEW"
node desktop/test/dailyBeta.mjs "--initial-resources=$NEW" "--resources=$OLD"
```

## Open a pull request · 提交改动

Keep one change per PR when practical. Explain the problem, how to reproduce it, the tests you ran and what remains unverified. Check UI in both languages and themes at 980 × 640. Include only anonymous screenshots. For new dependencies or artwork, identify the source and license. Respect the [code of conduct](CODE_OF_CONDUCT.md) and review the [MIT license](LICENSE) and [third-party notices](docs/THIRD_PARTY_NOTICES.md).

尽量让每个 PR 聚焦一件事。说明问题、复现方法、验证结果和未测范围。界面请检查中英文、深浅色和 980 × 640 窗口，截图只用匿名数据。新增依赖或素材请注明来源与许可。请阅读[行为规范](CODE_OF_CONDUCT.md)、[MIT 许可证](LICENSE)和[第三方声明](docs/THIRD_PARTY_NOTICES.md)。
