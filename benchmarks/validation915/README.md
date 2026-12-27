# v0.9.15 离线对照与独立判分

这里只含项目准备、判分和描述性统计工具。运行示例只需本机工具，无需登录、打开应用、安装软件或远端请求。在仓库根目录操作。所有输出 JSON 和实验副本都放在仓库外的专用空目录。

## 先固定实验

1. 预先确定版本 A、B，每个题目和每位具体成员的模型、档位、CLI 版本、模式、工具授权、超时、依赖、首轮或续接、是否启用额外验收与附件字节。固定题面、环境和独立验收表。除预先定义的版本差异，无关改变另起 profile。整单有多位参与者时 profile 也要绑定其他成员和阶段设置。
2. 每个重复编号分别建立 A、B 的全新项目和线程。交替 AB、BA 顺序。不得混用已有候选、手工补丁、另一组答案或验收脚本。服务缓存与负载不完全受控，保留异常说明。授权等待如需剔除，双方应使用同一计时规则并分列原始墙钟时长。
3. 保留所有尝试，包括失败、取消、超时、未派发和缺报。重复点击、手动重试均单列，不用最成功的一次替换失败。选定最终候选、核对改动范围，并在与生成过程隔离的环境运行外部判分器。输出取自同一最终工作树。不向模型提供判题文件。
4. 数字来自已授权、脱敏后的实验摘要。不要传入真实项目路径、原始会话、账号、提示词或密钥。工具不扫描用户目录。指纹必须从当次实际文件计算，项目准备命令输出题面首尾去空白后的 SHA-256 与基线元数据。某厂商的模型、缓存关系或自测边界未获证实时保留未知。

## 题目和命令

```sh
lab=$(mktemp -d)
suite=benchmarks/validation915

# 用 Node 22.13+ 和 Git 生成合成工程，重复各选新目录
node "$suite/prepare.mjs" "$lab/gallery-a1"
cat "$suite/prompt.txt"
node "$suite/judge.mjs" "$lab/gallery-a1"

# 实际 v0.9.14 工程还需 tar、固定提交和本机原有的两套 node_modules
node "$suite/project/prepare.mjs" "$lab/workspace-a1" --deps
cat "$suite/project/prompt.txt"
node "$suite/project/judge.mjs" "$lab/workspace-a1"
```

上例在**未答题**状态就运行判分，预期都退出 1。真实候选应将最后的路径换成该轮交付目录。退出 0 表示固定自动检查通过，1 表示未通过，2 表示无法核验。记录输出中的 `status`、`quality`、`scope` 和候选摘要。若该次派发失败或取消，保留派发终态，判分明细仍可单独附上。

- 合成工程 `gallery-desk-v1` 含共享 TypeScript、预加载、同步 IPC、面板状态和两项旧测试。Node 原生去类型运行，适合没有编译器的环境。独立判分检查旧功能、非法输入、排序、对象副本、最新请求和多个面板。旧版应为 8/23，完整样例 23/23。类型契约变更只检查文件有更新，不做 TypeScript 编译。
- 真实工程 `hub-workspace-order-v1` 从 `a248e1f7c5d6c4c113230b0e81abed8ec26354ca` 做本地 Git 归档，核对 1,060 个文件与整树标识，另建无远端、只有一个固定提交的仓库。省略 `--deps` 可单独准备源码。启用该选项只复制现有依赖，排除常见缓存和外部链接，不复制原仓库的 .git、未跟踪文件和本地配置。依赖必须来自可信且与基线匹配的本机安装。
- 工程判分在临时基线上叠加七个允许的文件，比较其他源码，分别执行 IPC 校验、真实索引跨页排序、React 中英文服务端渲染、原有与新增 Vitest、三套类型检查和 Vite、esbuild 构建。不使用候选提供的脚本入口或依赖。基线 10/17，完整样例 17/17。另需人工核对选择排序后回首页和首项、保留其他筛选、清除、晚到结果、键盘及布局。自动检测按现有 `aria-label` 约定查找控件。等价的标签关联若未匹配，应记录人工核查结论。两种题的新增测试数量都不能单独证明覆盖范围，需复核测试内容。
- 仅在审阅代码且信任来源后判分。临时副本、裁剪环境和 Node 网络防误用措施不能隔离恶意本机程序。以上脚本在 macOS、Node 24.19 上验证，其他平台和 Node 22 系列未实测。真实工程检查约需半分钟，运行中不要同时改动被核验目录。

## 输入和口径

```sh
node "$suite/demo.mjs" > "$lab/demo.json"
node "$suite/compare.mjs" "$lab/demo.json" > "$lab/report.json"
cp "$suite/runs.template.json" "$lab/runs.json"
# 将模板占位替换为本轮脱敏数据后执行
node "$suite/compare.mjs" "$lab/runs.json"
```

`demo.mjs` 输出虚构的两个厂商、14 行样例，产生 6 对，另两行因档位不同落单。第一组 3 对的开发 Token 增量中位数为 −15，四分位距为 27.5。第二组有 1 次失败、1 次缺报，因此只有 1 对同时满足质量与完整用量条件。缓存拆分与自测估算均不可用。这些数值不代表模型表现。也可直接输入上版 `comparison.json`，仅检查原始加总，旧式数据不自动纳入配对。

| 字段 | 用途 |
|---|---|
| a、b、runs | 两个不同版本字符串和逐次记录。每个 id 唯一。pair 在同组中代表预先分配的重复编号。 |
| task、base、promptHash、seedHash | 题目、固定项目提交、题面 SHA-256、可选输入摘要 SHA-256。seedHash 若有应双方都传。 |
| member、model、effort、cliVersion、profile | 同一具体成员、模型、推理档位、CLI 版本、实验模式与重要设置。不同成员或版本配置不合并。 |
| status、quality、scope | passed、failed、cancelled 或 unverified。质量按 passed、failed、skipped 计数。可选 scope 为固定判分版本。 |
| total、coding、missing | 全需求总量、其中开发阶段用量、未报告计量项数。明确 missing=0 才使用完整用量。未上报用 null。 |
| input、cached、output | 均指 coding 阶段。只在 splitTrusted 和 cacheInInput 都为 true、输入包含缓存、输入加输出等于 coding 时计算 input−cached+output。思考量和缓存不另加到总量。 |
| cliCalls、increments | 实际 CLI 启动次数与已核实的用量增量条数。一次 CLI 可产生多条增量。累计快照应先按同一线程可信起止差分，无法核验时不要相加。 |
| self、selfCount、selfUncachedOutput、selfMethod | 自测区间的估计量、该区间增量条数及可信缓存拆分后的估计量。以固定事件标定边界并记录方法版本。同一方法才比较。无法定位时全部留空，绝不从耗时或回复内容倒推。 |
| duration、codingSeconds | 按同一规则记录的全程与开发秒数。未知保持 null。 |

统计保留 `rows[].reported` 和问题标记。仅同一组和 pair 各有一条 A、B 时配对，重复一侧全部列入 `unpaired`，重复 id 则拒绝。各 `groups` 的 `all` 保留全部配对，`bothPassed` 只含双方通过同套判分、分母一致且无失败跳过的配对。各指标两侧都有可信值才进入该项统计，包括实际 0。自测按相同 `selfMethod` 分列。缺报不会抹去其他已知维度，如 CLI 次数。

`delta` 为 B 减 A，`pct` 为逐对增量除以 A 的百分数，A 为 0 时省略百分比。每个指标分别报告有效对数、中位数、线性插值四分位数、四分位距、绝对中位差、最小和最大。先逐对计算再汇总。样本少时列原数值和失败例，不作显著性、普适节省率或费用推断。

## 维护者自检

```sh
npm test -- test/qa915Comparison.test.ts test/qa915Gallery.test.ts
AGENT_HUB_QA915_PROJECT=1 npm test -- test/qa915Project.test.ts
```

第二条只在显式启用时跑两次独立工程判分。题目副本不包含上述 QA 用例。
