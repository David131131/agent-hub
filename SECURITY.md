# Security · 安全问题

[中文](#私下报告安全问题)

## Report privately

If you suspect unauthorized writes, unapproved model calls, credential disclosure, an unsafe update, or a way to send project data to the wrong recipient, **stop using the affected workflow**. Keep the project and any recovery copies. If a key was exposed, revoke it with the provider.

1. On the [repository security page](https://github.com/David131131/agent-hub/security), use **Report a vulnerability** if available. Confirm that the form is private before entering details. [GitHub private reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) is a separate repository setting.
2. If that option is unavailable, [ask the maintainers for a private contact](https://github.com/David131131/agent-hub/issues/new). The issue is public. Use only “Please provide a private security contact.” Keep all details private until a channel is confirmed.
3. In private, include the app version or commit, platform, observed impact, consent settings and the shortest reproducer using a disposable project. Replace account names, paths and content with fictitious values. Never attach secrets, raw transcripts, complete logs, a device code, a working token or a real repository.

Reports are welcome for the current stable release and the latest test build. Identify older affected builds if known. The maintainers should acknowledge the report privately, reproduce it with synthetic data, agree on disclosure timing and check both release channels before closing. No guaranteed response time or bounty is offered.

## Before running a project

- Check the release source, checksum and signature notes. Stop on an unexpected identity or digest. A locally signed Mac build has no verified publisher.
- Use a trusted folder, a backup and the narrowest useful permissions. Native clients keep their own tools, configuration and approval rules. Commands, tests, previews and extensions can run with your account's privileges and reach outside a working copy.
- Confirm the member, target directory, files and network access before approval. Stop work if the recipient or destination is unclear. See [data handling](PRIVACY.md) and [build limitations](docs/BETA_2.md).

## 私下报告安全问题

如果出现未授权写入、意外调用模型、凭证泄漏、更新包异常或项目内容交给错误成员，请先停止相关操作，保留工作副本和恢复文件。密钥泄漏时请在服务商处撤销。

1. 在[仓库安全页](https://github.com/David131131/agent-hub/security)寻找 **Report a vulnerability**。确认表单为私密报告后再填写。发布这份说明不会自动启用该功能。
2. 若没有私密入口，可在[公开 Issue](https://github.com/David131131/agent-hub/issues/new) 只写「请提供安全问题的私密联系方式」。确认渠道前请保留所有细节。
3. 私下提供应用版本、平台、影响、授权设置和虚构项目中的最短复现步骤。请勿附上真实路径、源码、完整日志、对话、账号、设备码或密钥。

当前稳定版与最新测试版均接受报告，旧版本受影响时请一并注明。维护者应私下确认，用模拟数据复现，协商公开时间，并检查两个更新渠道。项目暂未承诺固定响应时限或漏洞奖金。

安装前核对来源、校验值和签名说明。使用可信目录并保留备份，尽量缩小授权范围。原生客户端保留各自的工具、配置和审批规则。命令、测试、预览和扩展可能以当前用户权限访问工作副本之外的文件或网络。批准前请核对成员、文件和目标目录。详见[隐私说明](PRIVACY.md)和[版本限制](docs/BETA_2.md)。
