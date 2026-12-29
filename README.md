<h1 align="center">Agent Hub</h1>

<p align="center">
  <strong>One desktop workspace for your coding agents.</strong><br>
  Keep native tools and permissions, follow the team in a pixel studio and review changes before accepting them.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/David131131/agent-hub/releases/latest"><strong>Download stable</strong></a> ·
  <a href="#first-project">Quick start</a> · <a href="#connect-your-agents">Connect an agent</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/showcase/studio-en.gif">
  <img src="docs/images/showcase/studio-en.png" width="980" alt="Pine Radio in the pixel studio. Claude and Gemini finished layout and search. Codex and DSH are working on playback and keyboard tests.">
</picture>

*Offline demo with fictional tasks and files in the development build.* [Static preview](docs/images/showcase/studio-en.png)

**One account is enough.** Work directly with one agent or ask the **Lead** to propose a plan. Review the assignments, permissions and write location. In the **pixel studio**, select a member’s name to see the task, inspect activity or respond to a request. You can even [give one provider two roles](docs/GUIDE.md#在一个项目里设置多个成员) that share an account’s quota.

## Download

[Download a stable desktop package](https://github.com/David131131/agent-hub/releases/latest) from **Assets**. The app includes its runtime. No clone, build or separate Node.js installation is needed for the packaged app.

| Platform | Package and setup |
| --- | --- |
| Apple silicon Mac | Open `-mac-arm64.dmg`, drag **Agent Hub** to **Applications**, then launch it there. |
| Windows 11 x64 · experimental | Run `-win-x64-Setup.exe` or fully extract `-win-x64.zip` before opening `Agent Hub.exe`. [Windows guide](docs/WINDOWS.md) |

Check the package name, signature notes and checksum on the same release. If the checksum differs, stop. Availability and features depend on the release.

**Beta** · [Beta 2 notes and known issues](docs/BETA_2.md) describe work in progress. When a public test package is available, look for **Pre-release** on the [releases page](https://github.com/David131131/agent-hub/releases). Back up projects and settings before switching builds. [Run from source](#run-from-source) to try development changes.

## First project

1. **Explore offline.** In builds with the first-run guide, choose **Create sample project** and select a location outside an existing repository. Preview **Focus Garden**, enable interaction and start the timer. The sample works without a model or account. Or choose **Open existing project** for a folder you trust.
2. **Connect a member.** In the guide or **Accounts**, enable Codex or Claude Code, follow the installation and sign-in prompts, then test the connection. Confirming a test sends one short request and may use quota. In **Team**, enable the connected member and save.
3. **Change a copy.** Choose the member and **Edit a copy**. Try this request in Focus Garden.

   > Add a dark theme switch. Keep the timer running and the task list intact when I switch themes. Check the layout at phone width.

4. **Review the result.** Preview the candidate, toggle the theme twice and inspect the diff. Ask for revisions in the same session or accept the changes. In-place execution and manual saves to project files write directly to the original. Keep a backup.

[First run](docs/FIRST_RUN.md) · [Resume tomorrow](docs/BETA_1.md#everyday-development) · [Review and rollback](docs/GUIDE.md#审阅改动与回滚)

<details>
<summary>See the setup guide and the offline project</summary>

The guide uses a simulated connection. The second view is the running Focus Garden sample without an account or Git.

![Guide with a choice of official agents, opening a project or creating a sample](docs/images/showcase/guide-en.png)
![Focus Garden timer and task list in an interactive preview](docs/images/showcase/garden-en.png)

</details>

## Connect your agents

| Connection | What it can do |
| --- | --- |
| **Codex, Claude Code, Gemini (Antigravity), DeepSeek Harness (DSH)** | Plan, edit and test with each provider’s own CLI, tools and permissions. [Session resume and live input](docs/NATIVE_SESSIONS.md) depend on the CLI and version. |
| **Kimi Code** | Read-only consultation and review through its official CLI. |
| **Qwen, MiniMax, GLM, Grok, Doubao** | Chat, plan and review through the [built-in cloud API connections](docs/MODELS.md#云端-api). |
| **Ollama, LM Studio, custom HTTPS API** | Read-only by default. Eligible standalone models can edit isolated copies after [tool verification and project approval](docs/MODELS.md#双引擎与项目授权). |

<details>
<summary><strong>Sign-in, privacy and costs</strong></summary>

- Codex uses your ChatGPT account. Claude Code and Gemini use their providers’ sign-in flows. Follow Google’s installation instructions for Antigravity. Kimi Code may show a one-time code for its authorization page.
- DSH uses a separately billed DeepSeek API key. Confirming setup stores the key **in plain text** in your local DSH configuration. [DSH setup](docs/GUIDE.md#接入-deepseek)
- For local models, start your Ollama or LM Studio server and select a model under **Accounts**. A custom endpoint needs a Chat Completions-compatible HTTPS base URL, model ID and key.
- Cloud features may send project content to the selected provider and incur charges. **Local only** restricts the project’s model requests to verified local models. **Prefer local** allows cloud fallback. Updates and connection checks can still use the network. [Model routing](docs/MODELS.md#按项目决定推理位置)
- Keep credentials out of chat. Before opening an existing project, review its team, permissions, budget and imported context. Disabling a connection pauses new calls across projects on this machine. Requests already sent may finish.

</details>

## Help and privacy

In builds with **Settings → Routing & settings → Help & feedback**, preview and edit a local summary. Copy it or save a text file only if useful. Opening GitHub leaves the summary on your device. Paste only what you intend to make public. **Privacy & data** shows local storage and which items are eligible for cleanup.

[Report a bug](https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml) · [Suggest a feature](https://github.com/David131131/agent-hub/issues/new?template=feature_request.yml) · [Report security issues privately](SECURITY.md) · [Privacy](PRIVACY.md)

## Run from source

With Node.js 20 or newer and npm, run these commands from the repository root.

```sh
npm ci
npm ci --prefix desktop
npm run desktop:web
```

The browser demo uses sample data. For the Electron app with real local projects and your configured agents, replace the last command with `npm run desktop:dev`.

## Explore further

Most technical guides are in Simplified Chinese.

- [User guide](docs/GUIDE.md) · [Lead coordination](docs/GUIDE.md#交给-lead-协调) · [Usage and budgets](docs/USAGE.md) · [Permissions](docs/GUIDE.md#在左下角选择-agent-权限)
- [File editor](docs/WORKSPACE.md) · [Media](docs/MULTIMODAL_WORKSPACE.md) · [Checks](docs/VALIDATION.md) · [Preview](docs/GUIDE.md#成果中心与试运行) · [Memory](docs/MEMORY.md)
- [CLI](docs/GUIDE.md#命令行版) · [Custom tools](docs/GUIDE.md#接入自研工具) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Technical plans](docs/PLAN.md)

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [MIT license](LICENSE) · [Third-party notices](docs/THIRD_PARTY_NOTICES.md)
