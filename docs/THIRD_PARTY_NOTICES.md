# Third-party notices and asset inventory · 第三方声明与素材清单

Agent Hub project code is offered under the [MIT license](../LICENSE). Preserve the copyright and permission notice in copies of the software. The [MIT text](https://opensource.org/license/mit) is also available from the Open Source Initiative. Third-party components retain their own terms. A provider name identifies a supported connection. No provider endorsement, trademark rights, subscription or permission to redistribute a provider's software is implied.

## What ships

The [notice builder](../desktop/scripts/notices.mjs) uses the versions in the [CLI](../package-lock.json) and [desktop](../desktop/package-lock.json) lockfiles and reads installed license, notice and copying files. It checks installed names and versions and fails the build for missing license text. The list conservatively includes production packages, the bundled semver parser, Tailwind CSS and the winpty notice in node-pty. The [editor notice](../desktop/public/editor-notices.txt) is also part of the renderer.

| In the packaged notices directory | Source |
| --- | --- |
| `LICENSE.txt` | This project's MIT license |
| `THIRD_PARTY_NOTICES.txt` | Dependency copyright and license texts, including React, CodeMirror, Lezer, xterm, node-pty, Lucide, Zod and their dependencies |
| `Electron.txt`, `LICENSES.chromium.html` | Electron distribution and bundled Chromium notices |
| `Node.txt` | LICENSE from the Node runtime archive pinned in [node-runtime.json](../desktop/node-runtime.json) |

On macOS choose **Show Package Contents** and open `Contents/Resources/notices`. On Windows open `resources\notices` in the application folder. The build tools, platform packagers and separate official agent clients have their own terms. Check the output of each packaging platform, including installer resources, before distribution. A build-time list cannot establish the provenance of every asset.

## Visual sources

These references trace the files in this repository. Commit history alone does not establish rights to upstream art.

| Assets | Recorded source | Review before public distribution |
| --- | --- | --- |
| App icons in `desktop/build` and `desktop/public` | `16f2b44` | Confirm the original artwork and permission for icon distribution. |
| Claude, Codex, Gemini and DSH | `046d3ce` and `51decbb` | Check source art and the seated animation variants. |
| Kimi, Ollama, LM Studio and compatible endpoint | `010cabb` | Check the four original character sources. |
| Qwen, MiniMax, GLM and Grok | `d624e4c` and merge `84516c3` | Confirm the contribution and reuse terms. Doubao uses a text label. |
| Focus Garden | `a93cb56`, [template](../desktop/electron/starter/template.ts) and [artwork](../desktop/electron/starter/visuals.ts) | Recheck any replacements in the bundled sample. |
| [Social preview](images/showcase/social-preview.png) | Agent Hub icon and a staged pixel studio session with fictional tasks | Review the depicted characters and icon with the app. |
| [Bilingual product images](images/showcase/) | Beta 2 local recordings of the [studio and first-run fixture](../desktop/test/communityBetaUI.fixture.jsx) and the [offline sample](../desktop/test/firstRun919.electron.mjs) | Fictional projects and simulated agent status. Do not substitute private project screenshots. Review the depicted artwork with the app. |

The [mascot folder](../desktop/public/mascots/) contains 12 sets with six PNG poses per set. Before making a public test artifact, the maintainer should record the origin, creator, applicable license or grant and any attribution requirements for each set, icon and external contribution. Resolve missing evidence or replace the affected item before public distribution.

## 中文说明

Agent Hub 项目代码采用 [MIT 许可](../LICENSE)。复制软件时保留版权与许可声明。第三方依赖、服务商名称、独立客户端及外部作品各有自己的使用条件。

安装包的 `notices` 目录包含项目许可、固定版本依赖的许可证文本、Electron、Chromium 及随包 Node 的声明。macOS 在应用包的 `Contents/Resources/notices`，Windows 在安装目录的 `resources\notices`。另附[编辑器声明](../desktop/public/editor-notices.txt)。

上表按提交记录追溯图标、12 套像素角色的 72 张 PNG、专注花园及双语展示图。仓库历史只能证明文件何时进入项目。对外分发前，维护者还需逐组补齐原始来源、作者、许可或授权证明与署名要求，复核外部贡献及安装器资源。材料不完整时先取得许可或替换对应素材。
