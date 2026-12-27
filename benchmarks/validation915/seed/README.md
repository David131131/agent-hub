# 展馆工单台

这是一个离线桌面工单台的精简项目。输入和数据均为合成示例。

- `src/contract.ts` 定义共享数据和界面协议。
- `src/main.ts` 模拟主进程，唯一通道为 `desk:list`。主进程必须自行检查消息内容。
- `src/bridge.ts` 是受限的预加载桥，前端只能调用 `list`。
- `src/panel.ts` 管理页面。外壳在初次打开、切换展区、切换“仅未结”和按下“重试”时调用 `refresh(zone, openOnly)`。
- `preview.mjs` 是固定外壳，使用 Node 自带的类型剥离功能生成离线 HTML。示例启动器在内存复制 IPC 参数和返回值，不依赖 Electron。
- `test/legacy.test.mjs` 保护旧接口。无参数 `list()` 必须继续传 `undefined`，并保持原记录顺序。

使用 Node 22.13 或以上版本，推荐 24。执行 `node --experimental-strip-types --test` 运行测试。可选执行 `node preview.mjs` 生成 `preview.html`，用浏览器打开即可。不要安装软件。

仅修改四个 src 文件并在 test 新增 .test.mjs 文件。保持各模块现有具名导出，TypeScript 使用可直接剥离的语法。四个模块之间只使用类型导入，所有运行逻辑在各自模块内完成。请勿修改外壳、原有测试或示例数据契约。
