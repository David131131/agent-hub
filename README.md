# Agent Hub

在每个项目里选择团队、Lead 和交付总结人。Lead 负责理解需求和拆解任务。你可以在计划卡调整分工，让多个 Agent 或同一模型的多个独立会话并行工作。看板显示最新活动、文件改动与验收结果，交付后可以直接查看成果。媒体创作可单独选工具。

| 任务类型 | 默认交给 | 补充说明 |
|---|---|---|
| 后端 (`backend`)、运维 (`devops`)、测试 (`testing`) | **Codex** | OpenAI Codex CLI (`codex`) |
| 前端 (`frontend`)、设计 (`design`)、综合 (`general`) | **Claude Code** | Anthropic Claude CLI (`claude`)，默认 Lead |
| 数据 (`data`)、写作 (`writing`)、调研 (`research`)、执行总结 | **Gemini** | Antigravity CLI (`agy`)，可承担全栈开发、脚本、调研与总结，不限于文字工作 |

分配规则、负责总结的 Agent、模型与思考强度都可以在桌面端或配置文件里随时修改。

> 当前版本为 **v0.3.0**，包含 CLI 和 macOS 桌面端。规划见 [docs/PLAN.md](docs/PLAN.md)。

---

## 桌面端（macOS Electron，推荐）

桌面端位于 [desktop/](desktop/) 目录，通过 Electron IPC 直接复用 `src/core`（无需另起后端），内置 macOS 应用图标、浅/深色双主题与浏览器 Demo Mock 模式。

### 启动与安装

需要 Node.js 20+。安装并登录准备使用的官方 CLI，在项目中选择已登录的负责人。

```bash
npm install                   # 安装根目录核心/CLI 依赖
npm run desktop:install       # 首次安装桌面端依赖（React + Vite + Tailwind + Electron）
npm run desktop:dev           # 开发模式启动 Electron（直连本机 CLI 与 ~/.agent-hub）
npm run desktop:web           # 浏览器预览模式（自动启用 Mock 数据）
npm run desktop:build         # 类型检查并构建渲染层与 Electron 主进程
npm run desktop:install-app   # 打包安装 Agent Hub.app 到 /Applications 并创建桌面快捷入口
```

> 快捷键：`⌘1` 对话与计划 · `⌘2` 任务看板 · `⌘3` 项目与历史 · `⌘4` 账号与工具 · `⌘5` 路由与配置。

### 发送附件与创作媒体

在桌面端「对话与计划」点击输入框上方的「附件」，也可以拖入文件，或直接粘贴截图。用旁边的「对话」菜单切换到创作模式。只发附件时，默认让 Lead 总结要点。浏览器 Mock 不提供媒体功能。

**对话输入**

- PNG、JPEG、WebP 交给当前 Lead。Codex 通过 [`--image`](https://developers.openai.com/codex/cli/reference/) 接收图片，Claude 和 Gemini 通过文件工具读取临时副本。UTF-8 文本、代码、Markdown、CSV、JSON 等直接作为上下文。
- PDF 由 [Claude Code 的 Read 工具](https://code.claude.com/docs/en/tools-reference) 读取。DOCX、XLSX、PPTX、音频（WAV、MP3、M4A、AAC、OGG、FLAC）和视频（MP4、MOV、WebM）由 [Antigravity 的文件工具](https://antigravity.google/docs/changelog/?version=1.1.12) 提取内容。需要相应 CLI 登录，实际可读格式、长度和精度取决于所选模型。提取结果可能有省略，请核对重要数字和转写。
- 每次最多 5 个文件，单个最多 20 MB，合计最多 32 MB，其中文本共用 48 KB。提取内容和附件文本会进入对话上下文，也可能随评审或额度交接发送给其他 Agent。只上传允许对应服务处理的资料。

**创作工具**

| 菜单项 | CLI 模式 | 生成方式 |
|---|---|---|
| 图片 · Codex / Gemini | `codex-image` / `gemini-image` | 请求 CLI 的原生生图工具，可加参考图。账号、模型和 CLI 都需支持，失败不会自动切到计费 API。 |
| 3D 模型 / 3D 动画 | `model` / `animation` | Agent 设计低多边形场景，本机导出带顶点色的 OBJ，或用支持 libx264 的 FFmpeg 编码 6 秒环绕 MP4。可加参考图。 |
| 器乐作曲 | `compose` | Agent 编写音符，本机用四种合成音色输出最长 60 秒的 WAV。 |
| 图片 · GPT Image API | `openai-image` | 用文字调用 [GPT Image 2.6 Flare](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare)。 |
| 图片 / 视频 / 歌曲 · Google API | `google-image` / `google-video` / `google-music` | 分别使用 [Nano Banana](https://ai.google.dev/gemini-api/docs/image-generation)、[Gemini Omni](https://ai.google.dev/gemini-api/docs/omni)、[Lyria](https://ai.google.dev/gemini-api/docs/music-generation)。图片和视频支持附参考图。 |

每次创作独立使用本次描述和所选参考图。CLI 模式消耗相应账号额度，本机渲染的三种模式可选 Codex、Claude 或 Gemini 负责设计。3D 由最多 80 个基础几何体组成，适合概念模型。Agent Hub 只渲染校验通过的几何参数和乐谱。

**单独计费的 API** 需要相应服务开通模型权限。可在桌面输入框填写仅本次使用的 Key，或设置 `OPENAI_API_KEY`、`GEMINI_API_KEY`（也接受 `GOOGLE_API_KEY`）。请勿把 Key 写入提示词或项目文件。桌面端发送前会单独确认，命令行必须加 `--confirm-api`。停止等待可能无法撤销已发出的请求或费用。

**保存与复用**　桌面端按项目和对话将文件副本存到 `~/.agent-hub/workspaces/*.media/`，支持按文件名搜索、预览图片和音视频、旋转查看生成的 OBJ、另存为。点「再用」可重新附上兼容的文件。发送给 CLI 的临时副本会在本轮结束时清理。生成文件默认不写入项目目录。

```bash
agent-hub chat "对照截图和录音整理需求" -f 界面.png -f 访谈.wav
agent-hub plan "给出实施计划" -f 需求.pdf
agent-hub create codex-image "设计一张春日海报"
agent-hub create model "林间小木屋" --agent claude -o cabin.obj
agent-hub create animation "雪地灯塔" --agent gemini -o lighthouse.mp4
agent-hub create compose "轻快的钢琴前奏" -o intro.wav
# 以下请求会产生独立的 Google API 费用
agent-hub create google-video "镜头缓慢拉远" -f 场景.png --confirm-api
```

CLI 的 `chat`、`run`、`plan` 支持重复指定 `-f`。`chat` 的附件只随第一轮发送。`create` 默认写入当前目录，`-o` 指定的文件已存在时会停止。

### 在同一项目里继续不同的对话

打开「对话与计划」，点击右上角的「新对话」开始另一个话题。原对话会自动保留。点击左上角的对话标题可以重命名。

- 按 `⌘K` 或点击「对话历史」，可在当前项目里搜索标题、消息正文、评审纪要和任务计划。每段对话显示最近一次匹配的内容。用 ↑ ↓ 选择，按回车打开并定位到对应消息，按 Esc 关闭。
- 每段对话分别保存 Lead 记忆、全员评审开关、待确认计划、指定的负责人和最近的看板。切换对话不会执行计划或回退项目文件。项目正在思考或执行时，请等任务结束或停止后再切换。
- 对话保存在本机 `~/.agent-hub/workspaces/`。应用重启后回到上次使用的对话。未发送的草稿在当前窗口内按对话保留，关闭窗口后不保留。
- 长对话先显示最近 120 条，可加载更早的消息。搜索覆盖本地保存的全部消息，发给模型的上下文仍沿用原有长度限制。升级后可以继续旧版磁盘上仍有的对话，此前已清空或被旧版截断的内容无法恢复。
- 从项目列表移除会保留对话记录，重新导入同一路径即可查看。选择「移至废纸篓」会把项目文件夹和本机对话记录分别移至废纸篓。

### 查看任务是否还在运行

在「看板」中，原目录模式一次执行一项，同批任务会逐项更新完成数。隔离模式下，已交回改动的任务会显示「待合并」，合并后才记为完成。点开任务查看输出、已运行时长和最近输出时间。几分钟没有输出也可能是 Agent 正在等待模型或工具返回。

在终端运行 `agent-hub progress --watch` 可每 3 秒刷新最近一次运行。也可以用 `agent-hub progress 运行编号 --watch` 跟踪指定运行。按 Ctrl+C 退出查看，不会停止执行。旧版运行中的「已返回，待确认」仅表示日志中已出现 Agent 回复，仍需核对整批结果。

macOS 上，后台任务会被提示避免重复启动 Electron 窗口。Codex 沙盒会为直接启动 Electron 的 npm 脚本临时设置保护，保留 Node 测试和普通命令。直接执行二进制、使用其他包管理器或自定义脚本 shell 时仍可能弹出崩溃提示。检测到异常退出或拦截时，请查看验收报告中的待复核项。此保护不更改项目脚本、系统设置或用户确认的独立验收命令。

### 多个项目同时工作

在项目 A 确认执行后，直接点击左侧的项目 B 即可继续对话、评审或启动另一份计划。左侧显示后台项目数和各自的进度。点回运行中的项目会打开对应的看板。任务完成后，原项目会显示「已完成」「需检查」「失败」等提示，点击可查阅报告。

- 项目之间各自保存聊天、计划、任务日志和验收结果。切换项目或标签页时会保留未发送的聊天草稿，关闭窗口后不保留草稿。
- 停止按钮只影响当前项目。对话、评审和执行中的项目可以停止，停止总结不会撤销已交付的改动。
- 每个项目同一时间处理一次对话或执行一份计划。执行期间可先写下一条消息，等任务结束后发送。同一目录、指向它的符号链接及上下级目录会互相保护。桌面端的保护范围限于当前应用进程。
- 关闭 Mac 窗口后任务会继续。点击 Dock 图标即可查看进度。使用 `⌘Q` 退出应用时，如果有任务未结束，会提示继续运行或停止全部任务并退出。
- `concurrency` 仍按单个项目计算。多个项目同时执行会增加模型额度和本机资源消耗。修改全局配置不会更换已经启动的任务所用的模型和验收策略。

### 项目团队与并行工作

1. 打开项目，在「对话」或「看板」顶部点「项目团队」，勾选参与的成员，分别指定负责人和交付总结人。可以关闭模型总结，仍会生成执行与验收报告。输入框下方可调整具体模型与思考强度。
2. 例如让两项任务同时交给 Claude，在计划卡给两个没有依赖关系的任务都选 Claude，将「同时执行上限」设为 2 或更大。Agent Hub 分别启动两个 CLI 会话，使用独立工作目录，共用同一账号的额度和限流。仍需等待依赖和可用名额。
3. 干净的 Git 仓库使用独立工作树。Git 根目录有未提交修改或尚无首次提交时，桌面端会在可并行的计划中提供「快照并行」。选择「原目录串行」会让任务逐个运行。非 Git 目录和仓库子目录只支持原目录串行。
4. 执行时，在顶部展开进度，点击任务查看「活动与交接」。侧栏显示每个成员当前的任务数。工具活动取决于 CLI 提供的事件，文件变化可能合并显示，最终以验收报告为准。
5. 交付后打开看板「成果预览」。也可从对话中的报告展开。支持网页桌面和手机宽度、图片、音视频、OBJ、Markdown、表格和源码。预览读取交付列表中文件的**当前版本**。网页只渲染静态内容和部分本地样式、图片，脚本和外部请求已停用。需要运行交互应用或查看大文件时，用「定位文件」进入项目。

团队偏好按项目路径保存在本机 `~/.agent-hub/teams/`，优先于配置文件，对 CLI 和桌面端都有效。「恢复跟随配置」移除此项目的个人覆盖。切换 Lead 时保留对话和最近交付摘要，新负责人使用自己的 CLI 会话。

**快照的范围**。快照复制已跟踪文件和未忽略的新文件，跳过常见密钥、数据库、`.env` 和部分缓存。请先检查未忽略文件中是否有敏感内容。上限为 3 万个文件或 512 MB，遇到符号链接或子模块会停止。验收后只向原工作区应用差异，保留分支、提交和暂存区。检测到原项目变化或无法应用补丁时会保留候选目录供手动检查。未交付的快照不自动恢复，副本可能包含未提交内容，位置见运行报告。

### 任务交接与用量

- 每个任务的活动记录和交接笔记分别保存在 `~/.agent-hub/runs/<运行编号>/steps/<任务编号>.jsonl` 与同名 `.md` 中。记录可见的工具动作、文件变化、重试和交付状态。下游任务只接收直接前置任务的交接摘要，以及同批其他任务的标题，避免重复工作。
- 「精简上下文」默认开启。单项任务的项目说明上限从 12,000 字符降至 2,800 字符，前置交接摘要每项约 900 字符，合计约 3,500 字符。任务详情中的提示字符数包含重试，实际 token 和费用还受模型、缓存、工具读取和输出影响。
- 新对话默认关闭全员评审，原有对话保留设置。需要多方讨论时可在输入框下方开启。总结人独立读取执行结果，无需重放整段对话。

### 智能任务分配

打开「对话与计划」，每个任务下方都能看到预计负责人和选人理由。比如后端任务默认交给 Codex，如果它的剩余额度只有 1%，而 Claude 还有 62%，计划会显示改派原因。点击「自动分配」可以为这次计划指定负责人。切换项目或重新打开应用会保留选择，新计划沿用原有规则。

自动分配默认开启。在「路由与配置」（`⌘5`）可调整全局或单个项目的保留线，也可以单独关闭负载均衡、历史参考或整个智能分配功能。分配仅影响计划里的开发任务，Lead、评审、修复和总结保留各自的选人规则。

1. 先按任务分配矩阵或 Lead 建议选择，排除未安装或已知未登录的 Agent。候选人按 `fallbackOrder` 顺序补充。
2. 取有效的 5 小时、周额度中较低的剩余值。剩余不超过保留线（默认 10%）且有额度充足的候选人时优先改派。已知为 0% 的 Agent 暂停接单，未知额度保留原有优先级。仍有额度时可手动指定。
3. 从本机最近 150 条运行目录里选取当前项目最多 30 次已结束的运行。同一 Agent 执行同类任务至少 3 次且成功率低于 50% 时，优先考虑其他候选人。取消、跳过、未交付的暂存结果、合并冲突和已识别的额度错误不计入统计。
4. 默认优先保留同批指定给同一模型的分工。其他情况优先选择正在执行任务较少的候选人，负载相同时保留原有优先级。桌面端统计同一应用进程中的跨项目任务，CLI 只统计本次运行。每个任务启动时会重新检查，实际分工、交接和原因可在日志与项目历史里查看。

桌面端复用左下角的额度查询。面板刷新时会在 `~/.agent-hub/routing-quota-*.json` 保存窗口百分比和时间信息，供配置了相同 CLI 路径的桌面端与命令行使用。快照只在 2 分钟内有效，过了重置时间的窗口会被忽略。CLI 不额外查询账号，缺少有效快照时仍可按任务类型、历史和负载分配。运行中遇到限流仍会交接，智能分配会在本次运行的后续任务中避开已触发限流的 Agent。

### 动态计划调整

多批次计划可以在执行前勾选「本次动态调整计划」。这项功能**默认关闭**。要修改全局或项目默认值，打开「配置」（`⌘5`）。默认每次运行最多额外调用 Lead 2 次，上限可设为 1～5 次。

例如，原计划让类型定义和页面在接口完成后并行开发。第一批发现接口实际使用 `user_id`，Lead 可以给页面任务补充字段说明，并要求它等待类型定义。看板会根据新增依赖重新分批，已完成的接口任务会保留。

- 只在 Git 隔离运行中复核。每批合并后，如果还有未被阻塞的后续任务，当前 Lead 会在独立临时目录中以只读模式查看任务摘要、执行状态、文件清单和待办说明。单批计划不会发起复核。
- 开启后，校验通过的补充说明和新增依赖会自动生效。Lead 不能通过调整接口增删任务、移除已有依赖、改写验收标准或覆盖手动分配。循环依赖、未知任务、涉及受阻或已执行任务的修改会使整批建议失效。复核失败时沿用现有计划。
- 聊天计划卡和看板同步显示新顺序。「看板」和「项目 → 运行详情」保留每次复核的原因、补充说明及新增依赖。原计划保存在 `plan.json`，调整后的计划和记录随检查点与运行结果保存。中断恢复会校验调整记录，复用已完成任务，沿用剩余复核次数。
- 复核会消耗模型额度。原目录运行、所有后续任务均被阻塞或没有剩余批次时自动跳过。命令行的 `run`、`chat` 和 `retry` 支持 `--adaptive` 与 `--no-adaptive` 覆盖本次设置。

### 桌面端主要功能

- **左侧项目管理与状态**：竖排展示全部项目，支持 `+` 新建或导入本地仓库（可填项目名、目录与项目备注，导入时默认不修改仓库）；每个项目右侧 `···` 菜单提供重命名/编辑上下文、打开项目配置、Finder 打开、复制路径、从列表移除、移至废纸篓；运行中会同步显示 `思考中` / `讨论中` / `工作中` 状态。
- **全员启动评审会（Kickoff Meeting）** 可在输入框下方开启。Lead 提出草案，其他已启用且可用的成员并行只读审阅，Lead 汇总最终计划卡。
- **模型与思考强度选择器**：对话框下方直接选择 Claude / Codex / Gemini 各自调用的模型与推理等级（`effort`），支持动态读取 `agy models` 与 `~/.codex/config.toml` 默认模型，也可填写自定义模型 ID；切换时保留当前对话上下文。
- **任务看板与实时日志**：按批次 / 状态 / Agent 三种视图切换，可查看验收报告、自动修复记录和文件清单，复制 `git diff` 命令对比改动；点击任务弹出实时日志抽屉查看输出、改动文件、保留分支与额度接力记录。
- **左下角实时剩余额度**：展示三家订阅的 `5h` 与 `周` 剩余百分比与重置时间（带 45s 缓存，每分钟可见时与窗口聚焦时自动刷新，支持手动刷新。Claude 限流期间会等待服务端指定的重试时间，至少等待 60 秒，显示缓存时会注明）。
- **聊天记忆持久化**：每个项目的聊天记录、评审纪要、计划/看板状态及 Lead 会话记忆（`sessionId`、`activeAgent`、`history`）均保存在 `~/.agent-hub/workspaces/`，重启 App 后自动恢复。
- **账号与配置页**：检测三家 CLI 安装/登录状态，提供一键唤起 Terminal 安装/登录、Ping 测试与 `PATH` 诊断；配置页支持全局 `~/.agent-hub/config.json` 与项目 `.agent-hub.json` 覆盖切换、9 类任务路由矩阵、降级顺序、总结 Agent、模型/思考强度/沙盒参数及 JSON 编辑。

---

## 账号与额度说明

Agent Hub **不保存账号密码**：

- **Claude Code** → `claude`（Claude 账号，`claude auth status` 检测登录、`claude auth login` 登录；脚本化调用 `claude -p` 消耗订阅额度，界面展示的折算值仅为 CLI 返回的 API 等价参考）
- **Codex** → `codex`（ChatGPT 账号，`codex login status` 检测、`codex login` 登录；实时额度通过 `codex app-server` 查询）
- **Antigravity CLI** → `agy`（Google 账号，`agy usage --json` 免费检测登录并读取实时额度）

> 桌面端读取 Claude 实时额度时，会只读访问 Claude Code 已存储在系统钥匙串（`Claude Code-credentials`）或 `~/.claude/.credentials.json` 中的 OAuth 令牌以查询 `api.anthropic.com/api/oauth/usage`，**不会刷新或回写令牌**。首次打开重新签名的 App 时若 macOS 弹出钥匙串授权提示，点「允许 / 始终允许」即可。

---

## 命令行版（CLI）

```bash
npm run build
npm link                      # 之后在任何目录都能直接用 agent-hub 命令
```

常用命令：

```bash
agent-hub doctor              # 检查三个 agent 安装与登录状态
agent-hub doctor --ping       # 发一个极小测试请求确认真实可用（消耗少量额度）
agent-hub install codex       # 安装缺失的 CLI（会先提示将执行的命令）
agent-hub login codex         # 打开官方登录流程

agent-hub new 我的网站         # 新建自带 git 与 PROJECT.md 的项目文件夹
cd ~/AgentHub/projects/我的网站
agent-hub                     # 进入对话（/status 查看状态、/cost 查看折算、/exit 退出）

agent-hub run "给项目加登录"   # 出计划 → 确认 → 执行 → 验收 → 总结
agent-hub run --adaptive "生成接口、类型和页面"  # 允许批次之间复核计划
agent-hub retry 20261219-151200-abcd  # 用历史中的运行编号重跑未完成任务
agent-hub plan "补充文档测试"  # 只看计划，不执行
agent-hub chat -v             # 实时显示 agent 原始输出
agent-hub -d ~/某个文件夹      # 在指定目录工作
```

---

## 工作原理

1. **对话与评审会**：Lead（默认 Claude）以只读方式了解项目；需求清楚时输出计划草案，开启「全员评审」后由其他已启用成员并行只读审阅，Lead 汇总出最终计划。
2. **智能任务分配**会结合任务类型、额度、同类任务记录和当前负载选人，详见[分配规则](#智能任务分配)。
3. **并行与隔离**。干净的 Git 仓库使用独立工作树。有未提交修改的 Git 根目录可在桌面端选择快照，详见[项目团队与并行工作](#项目团队与并行工作)。
4. **额度耗尽自动接力**：无论在 Lead 对话、评审汇总、任务执行中途还是最终总结阶段，一旦检测到额度/速率限制错误，会自动保留当前目录/worktree 中的已有文件与上下文，交接给下一个可用模型继续完成。
5. **验收与交付**。在独立工作区中，先核对每项任务的实际改动和提交，再逐批合入候选分支。汇总检查通过或没有发现新增失败时，只有原分支、起始提交和工作区状态仍符合要求，才会快进更新原项目。总结 Agent 按任务完成标准核对实际结果。

### 看懂验收报告

聊天、看板和运行历史分别显示执行结果、检查状态和项目是否已更新。任务失败时保留分支和工作目录，依赖它的任务会跳过。其他独立任务仍有机会交付，此时报告显示「部分完成」。取消不会触发自动修复。

- **检查通过**表示发现的检查均已通过。仍需人工确认界面效果和需求细节。
- **未完整验证**适用于没有可执行检查、工具缺失、关闭验收或修改前已有相同报错的情况。只要没有新增失败，仍可更新项目。基线对比按检查名称和错误输出匹配，动态时间等不同可能导致旧错误被识别为新增。
- **验收失败**时先尝试修复新增问题，每轮都重新验收。达到上限或验收超时后停止。隔离模式会保留候选目录，原目录模式下已经写入的文件仍留在原处。

在桌面端「项目与历史」打开中断记录可查看现场。原项目、分支及起始提交没变，且工作区干净时，可从检查点恢复。已记录的成功任务会复用，未完成的任务在新副本中重跑，不自动套用旧草稿。原目录模式需人工检查。计划、日志、检查点及结果保存在 `~/.agent-hub/runs/`，保留的副本位于 `~/.agent-hub/worktrees/`。

### 网络中断与失败任务恢复

**自动重试**只用于独立 Git 副本内的开发任务。遇到已识别的网络中断或临时服务故障（如 HTTP 503），默认等 1 秒后由同一个 Agent 在同一目录续做。等待和重试共用原有超时，整个任务的重试次数在交接后也不会重置。点击停止可取消等待。限流沿用额度交接，登录、权限、任务超时、编译或验收失败不会触发这类重试。

在「配置 → 并行与执行 → 临时故障自动重试」可以关闭，或设置每项任务最多重试 1～3 次。每次等待依次为 1、2、4 秒。额外调用可能消耗额度。隔离副本只保护本地项目文件，无法撤销外部系统里的操作。涉及外部写入时可先关闭自动重试。

**手动重跑**适用于执行失败或部分交付的隔离运行。从「看板」或「项目 → 运行详情」选择「重跑未完成任务」，也可以在原项目目录执行 `agent-hub retry <运行编号>`。确认前会列出失败、合并失败和因依赖被跳过的任务。新运行按当前配置重新分配，复用已交付的依赖结果。它会重新验收并生成单独的记录，旧的失败副本和日志会保留，未交付草稿不会自动带入。

重跑要求原项目仍处于相同分支、相同交付提交且工作区干净。项目已变化时请核对现场并重新规划。主动取消、验收未通过的候选版本、直接修改原目录的运行，以及无法确认提交的旧记录，需要先人工检查。应用意外退出时仍使用「从检查点恢复」。

### 验收范围与权限

自动验收默认开启。Agent Hub 在临时副本里执行项目命令，跳过 `.git`、`.env*` 与常见构建目录，复用原项目的 `node_modules` 链接，不自动安装 Node 依赖。**副本没有安全沙盒。** 项目命令及新生成的脚本会使用当前用户权限和进程环境，可能访问本机文件或网络。只在可信项目使用。CLI 的 `--yes` 表示同意计划和本机检查，允许原目录运行还需额外提供 `--in-place`。执行失败或部分完成时 `agent-hub run` 返回非零状态。

| 项目 | 自动发现的检查 |
|---|---|
| Node、React、Vue、Next.js | 根目录脚本 `typecheck`、`test`、`build`、`test:smoke`。没有冒烟脚本时，对简单的 `node 文件.js` 启动入口检查语法。入口显式使用 `process.env.HOST`、`process.env.PORT` 和 `.listen()` 时还会探测本机 HTTP 响应 |
| Python | `python3 -m compileall`，发现测试目录、pytest 配置或匹配的测试文件时运行 pytest |
| Rust / Swift Package | Cargo check 和 test，Swift build 及存在 Tests 目录时的 test |
| 静态站点和文档 | 检查改动文本的冲突标记、文档非空、常见 JSON 格式和静态 HTML 的本地资源。不会执行浏览器渲染或自动判断文案是否符合业务需求 |

在「路由与配置」可调整自动验收和修复。默认最多修复 2 轮，优先由相关任务的 Agent 处理，再尝试其他可用 Agent。设为 0 可保留检查并禁用修复。每次修复都会消耗所调用模型的额度。下面的可选配置指定了修复 Agent 并追加项目自定义检查，每个数组包含可执行文件及其参数。

```json
{
  "verification": {
    "enabled": true,
    "maxRepairRounds": 2,
    "repairAgent": "codex",
    "timeoutSeconds": 180,
    "commands": [["node", "scripts/check-api.mjs"]]
  }
}
```

---

## 配置

```bash
agent-hub config --init       # 生成 ~/.agent-hub/config.json（包含全部默认值）
```

常用配置项（项目根目录放 `.agent-hub.json` 可只覆盖个别字段）：

- `enabledAgents` 控制可分配的成员，`lead` 指定负责人，默认 `"claude"`。
- `parallelWorkers` 控制同模型分工优先，`compactContext` 控制上下文精简，默认均开启。
- `reviewer`：执行后总结的 Agent（默认 `"gemini"`）
- `routing`：任务类型 → agent 映射
- `fallbackOrder`：不可用或额度耗尽时的接力顺序（默认 `["claude", "codex", "gemini"]`）
- `concurrency`：最大并发任务数（默认 `3`）
- `maxTaskRetries` 控制临时故障自动重试次数，默认 `1`，可选 `0`～`3`。
- `taskTimeoutMinutes`：单个任务超时分钟数（默认 `30`）
- `adaptivePlanning` 的默认值为 `{"enabled":false,"maxReviews":2}`，控制动态调整与单次运行的复核上限。
- `smartRouting` 的默认值为 `{"enabled":true,"reservePercent":10,"balanceLoad":true,"useHistory":true}`。将 `enabled` 设为 `false` 可沿用固定路由和不可用时的降级顺序。
- `trustLeadAgentChoice`：是否优先采纳 Lead 的选人建议（默认 `false`）
- `agents.<id>.model` / `agents.<id>.effort`：指定模型与思考强度；留空则跟随各 CLI 默认值
- `agents.claude.workerPermissionMode` / `allowedTools`：Claude worker 权限控制（默认 `"acceptEdits"`）
- `agents.codex.workerSandbox`：Codex 沙盒模式（默认 `"workspace-write"`）
- `agents.gemini.workerArgs`：Antigravity worker 参数（默认 `["--sandbox", "--dangerously-skip-permissions"]`）

新建项目会生成 `PROJECT.md`。导入已有项目时默认不创建文件或初始化 Git，项目备注按路径保存在 `~/.agent-hub/notes/`，会随提示发送给 Agent。系统还会合并读取根目录的 `AGENTS.md`、`CLAUDE.md`、`PROJECT.md` 和 `README.md`，长内容会截断。

---

## 开发与目录结构

```bash
npm run dev -- doctor         # 直接运行 CLI 源码
npm run typecheck             # 根目录类型检查
npm run build                 # 编译 src/ → dist/
npm test                      # 运行全部单元测试（使用假 CLI，不消耗额度）
npm run desktop:build         # 桌面端类型检查 + Vite 构建 + Electron 打包
```

```text
src/
  core/                       核心逻辑（CLI 与桌面端共用）
    adapters/                 claude.ts / codex.ts / gemini.ts
    config.ts                 配置校验与加载（全局 ← 项目覆盖）
    lead.ts                   Lead 会话、对话记忆与额度交接
    meeting.ts                项目启动评审会编排
    plan.ts                   计划 Schema 校验与批次划分
    adaptive.ts               批次复核与动态计划校验
    router.ts                 任务分配与计划预览
    routingSignals.ts         额度快照、项目执行记录与当前负载
    quota.ts                  额度/限流错误识别与接力提示词
    executor.ts               worktree 隔离、并行执行、自动接力与合并
    verification.ts / smoke.ts   发现并执行项目检查与本地启动探测
    delivery.ts / recovery.ts    候选验收、自动修复与检查点恢复
    retry.ts                     临时故障识别、等待和同目录续做
    hub.ts                    对外统一入口
  cli/                        命令行界面
desktop/
  electron/                   Electron 主进程、preload 与本地服务
    claudeUsage.ts            Claude 实时额度读取
    codexUsage.ts             Codex app-server 实时额度读取
    quota.ts                  三家额度汇总与缓存
    models.ts                 动态模型与思考强度列表
    projects.ts               项目管理、标签、隐藏与安全移至废纸篓
    workspaces.ts             按项目和对话持久化聊天记忆与看板状态
    runs.ts / settings.ts     历史运行记录与配置读写
  src/                        React 19 + Vite + Tailwind v4 渲染层
  build/                      macOS 应用图标（icon.icns / icon.png）
  scripts/                    Electron 开发、打包与本地安装脚本
test/                         单元测试（含 adapters / plan / executor / meeting / handoff / codexUsage）
```
