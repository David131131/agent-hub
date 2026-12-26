# 用本机 Agent Hub 开发 v0.9.7

## 任务与结果

在 macOS 已安装的 v0.9.6 中，导入以 `a182790` 为起点的独立开发副本。Codex 在主对话提出有依赖的两项计划。确认「交给 Lead 协调」中的收件人和原生模型后，Codex 编写重复分工判断，Gemini 在第一份候选的基础上编写独立测试。两个成员各工作一轮，没有额外模型重试。

| 阶段 | 产物 | 本地候选 |
| --- | --- | --- |
| Codex 实现 | `src/core/leadDuplicate.ts` | `0e25ea108b` |
| Gemini 验证 | `test/leadDuplicate.test.ts`，18 项测试 | `edca331203` |
| Agent Hub 组合 | 相对基线仅新增上述两个文件 | `20f0c3e988` |

以上编号只用于这次本机副本追溯，未发布到远程。实际的桌面流程停在「等待审阅」。没有把组合版本采纳到用户原项目，也没有改写安装版。主开发在集成分支核对并纳入这两个文件，另外把行尾句号清理改为逐行从末尾扫描，避免在连续标点上重复回溯。

Gemini 报告隔离目录中缺少测试依赖，且其运行环境无法直接检查关联的 Git 工作树。没有安装依赖或放宽权限。为了避免在两位成员和最终组合阶段重复跑三套全仓检查，本次在安装版跳过这三次整组检查。对从组合候选提取的两个原文件使用集成环境已有的 Vitest 单独验证，18 项通过。修改后的集成版本也通过这 18 项和全量回归。这里区分了撰写测试、运行测试和最终验收。

## 实际开销

| 本机记录 | 报告 Token | 其中已知缓存读取 | Hub 记录的任务正文字符 |
| --- | ---: | ---: | ---: |
| Codex 规划 | 20,512 | 0 | 440 |
| Codex 实现 | 96,486 | 86,191 | 756 |
| Gemini 编写测试 | 73,046 | 未单列 | 892 |
| 合计 | 190,044 | 至少 86,191 | 2,088 |

协调卡合计 169,532 Token，仅含两项执行。主对话另有规划记录。缓存读取已包含在原始输入中，未重复相加。Hub 记录的正文长度不含系统提示、工具输出和原生客户端自行读取的材料。以上为一次样本，无法据此推算费用、订阅扣减或节省比例。桌面控制连接中断且机器计时多次跳变，本轮不比较耗时。

## 从使用中发现的改进

| 现象 | v0.9.7 处理 |
| --- | --- |
| 桌面连接中断，无法确认原消息是否发出 | 本次恢复后查到已有计划，未重发。已有协调记录时可输入进度短句就地刷新，送达不明时不自动转交。未认定连接中断由应用引起。 |
| 计划卡同时显示 Gemini 和 Codex，实际是两个执行入口的建议不同 | 明示批量默认人选，保留 Lead 协调的指定成员和最终确认。 |
| 系统正在询问能否运行检查，卡片仍像在执行 | 显示等待批准。原生排队与需要用户协助分别处理。 |
| 跳过的构建看起来像已运行 | 拒绝时的进度明确显示已跳过。空检查、跳过和过期版本不会显示为全部通过。 |
| 原项目已有依赖，隔离目录中仍不一定可用 | 保留隔离边界。由用户在可信环境核验，后续可增加执行前的依赖可用性说明。 |

## 验证范围

- 本机真实账号用于上述一次 Codex 规划和两项工作。集成分支的自动化测试采用模拟响应、临时 Git 项目和本机回环服务。
- 正式 Electron 界面、预加载和主进程验证了候选组合、令牌提醒、接受并撤销、失败后改派。改派测试核对接收者、草稿全文和零次额外派发。中英文、浅深色及窄窗口另用离线界面夹具检查。
- 首次全量检查有 6 个计时或等待条件失败，另有一项提示语回归。保留单任务提示约定后，限制并发测试组为 5，在未放宽各用例内部时限的情况下重跑，159 个文件全部通过，1,814 项通过、4 项跳过。三项需 Windows，一项需本地离线安装包。根目录和桌面类型检查、两端构建通过，渲染包仍有体积提示。

```sh
AGENT_HUB_TEST_CODEX_LOOPBACK=1 npm test -- --maxWorkers=5 --minWorkers=1 --testTimeout=60000
npm run typecheck
npm run build
npm run desktop:build
desktop/node_modules/.bin/electron desktop/test/coordination.electron.mjs coverage/v097/coordination
desktop/node_modules/.bin/electron desktop/test/coordination.electron.mjs coverage/v097/reassign --handoff-test
desktop/node_modules/.bin/electron desktop/test/lead97UI.electron.cjs coverage/v097/lead97
desktop/node_modules/.bin/electron desktop/test/coordinationUI.electron.cjs coverage/v097/legacy
```
