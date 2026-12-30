<h1 align="center">Agent Hub</h1>

<p align="center">
  <strong>One desktop workspace for Codex, Claude Code, Gemini and DeepSeek.</strong><br>
  Keep each agent’s native tools and permissions. Follow the team in the pixel studio, then preview changes before you accept them.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/David131131/agent-hub/releases/tag/v1.0.0-beta.2"><strong>Download Beta 2</strong></a> ·
  <a href="https://github.com/David131131/agent-hub/releases/latest">Stable release</a> ·
  <a href="#first-project">Quick start</a> ·
  <a href="#connect-your-agents">Supported agents</a> ·
  <a href="LICENSE">MIT</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/showcase/studio-en.gif">
  <img src="docs/images/showcase/studio-en.png" width="980" alt="Pine Radio in the pixel studio. Claude and Gemini finished layout and search. Codex and DSH are working on playback and keyboard tests.">
</picture>

*A recording of the pixel studio with a fictional radio app and simulated tasks.* [Still image](docs/images/showcase/studio-en.png)

Adding a play button to a radio app? Ask Codex to implement it, then send just the changes you choose to Gemini for review. Both conversations stay with the project.

- **Choose a teammate or ask the Lead.** Work directly with one agent or [review a plan](docs/GUIDE.md#交给-lead-协调) before approving assignments, permissions and budgets. You can also [give one account two roles](docs/GUIDE.md#在一个项目里设置多个成员).
- **See who needs you.** Select a desk in the pixel studio to open that task, respond to an approval request or pick up the conversation.
- **Try the change first.** Choose **Edit a copy** to run a candidate, see the diff and check results, then accept it or ask for a revision. In-place execution and manual saves write directly to your project.

## Download

[Beta 2 release notes and checksums](https://github.com/David131131/agent-hub/releases/tag/v1.0.0-beta.2) · [Stable release](https://github.com/David131131/agent-hub/releases/latest) · [Known issues and rollback](docs/BETA_2.md)

| Beta 2 platform | Install |
| --- | --- |
| Apple silicon Mac | [Download the DMG](https://github.com/David131131/agent-hub/releases/download/v1.0.0-beta.2/Agent-Hub-1.0.0-beta.2-mac-arm64.dmg), drag **Agent Hub** to **Applications**, then open it there. [ZIP](https://github.com/David131131/agent-hub/releases/download/v1.0.0-beta.2/Agent-Hub-1.0.0-beta.2-mac-arm64.zip) also available. |
| Windows 11 x64 · experimental | [Run the installer](https://github.com/David131131/agent-hub/releases/download/v1.0.0-beta.2/Agent-Hub-1.0.0-beta.2-win-x64-Setup.exe) or fully extract the [portable ZIP](https://github.com/David131131/agent-hub/releases/download/v1.0.0-beta.2/Agent-Hub-1.0.0-beta.2-win-x64.zip) before opening `Agent Hub.exe`. [Windows guide](docs/WINDOWS.md) |

**Beta 2 is a pre-release.** The desktop packages include a runtime, so you can start without installing Node.js. The Mac app is ad hoc signed and has no Apple notarization. Windows may show an unknown publisher. Back up your work and compare the download with [SHA256SUMS](https://github.com/David131131/agent-hub/releases/download/v1.0.0-beta.2/SHA256SUMS). Stop if the checksum differs or the OS blocks the app. Features in the stable release may differ.

## First project

1. **Explore offline.** In the Beta 2 welcome screen, choose **Create sample project** and select a location outside an existing repository. Preview **Focus Garden**, enable interaction and start the timer. The sample works without a model or account. Or choose **Open existing project** for a folder you trust.
2. **Connect a member.** In the guide or **Accounts**, enable Codex or Claude Code, follow the installation and sign-in prompts, then test the connection. Confirming a test sends one short request and may use quota. In **Team**, enable the connected member and save.
3. **Change a copy.** Choose the member and **Edit a copy**. Try this request in Focus Garden.

   > Add a dark theme switch. Keep the timer running and the task list intact when I switch themes. Check the layout at phone width.

4. **Review the result.** Preview the candidate, toggle the theme twice and inspect the diff. Ask for revisions in the same session or accept the changes.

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

Under **Settings → Routing & settings → Help & feedback**, preview and edit a local summary. Copy it or save a text file only if useful. Opening GitHub leaves the summary on your device. Paste only what you intend to make public. **Privacy & data** shows local storage and which items are eligible for cleanup.

[Report a bug](https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml) · [Suggest a feature](https://github.com/David131131/agent-hub/issues/new?template=feature_request.yml) · [Report security issues privately](SECURITY.md) · [Privacy](PRIVACY.md)

[Volunteer test card](docs/PILOT.md) · [Social preview image](docs/images/showcase/social-preview.png)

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
