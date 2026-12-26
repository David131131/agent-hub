# Stockroom · 生鲜仓储工具第二版

目前工具只算某一天的库存。现在电商和门店同时预订，我们要从每天的事件流重建库存，处理重复扫码、超卖和临期库存。Node.js 24 ESM，离线，零第三方依赖。原有 stock.mjs 的 available(lots,sku,day)、原 cli.mjs 无参模式及既有测试都要兼容。不能改已有测试或 package.json，另建测试用 node --test 运行。

## 1. 事件导入与基础库存

从 stock.mjs 命名导出同步 replay(events)，每次调用独立，无外部状态，不修改输入。输入是数组，元素可为任意 JSON 值。返回对象至少有 results（每个事件一项）、stock、open 三个数组。所有示例中的标识符都是区分大小写的非空字符串，必须支持 __proto__ 这样的普通标识。day 是非负安全整数，按输入顺序处理，不排序。qty 是正安全整数，样例中合计不会溢出。每条事件含 id、day、op。额外字段忽略，以下为全部操作。

- {id:'e1',day:0,op:'receive',lot:'L1',sku:'tea',qty:5,expires:10} 批次号全局唯一，expires 是严格大于 day 的安全整数。同号重复入库为 LOT_EXISTS，即使库存耗尽也不能复用批次号。
- {id:'e2',day:1,op:'hold',order:'S1',items:[{sku:'tea',qty:2}]} 原子预留。
- {id:'e3',day:2,op:'ship',order:'S1'} 整单出库。
- {id:'e4',day:3,op:'cancel',order:'S1'} 整单取消。
- {id:'e5',day:4,op:'tick'} 只推进日期。

results 每条为 {id,code}，成功 OK，错误不抛。按顺序判定：①id 非法时返回 {id:null,code:'INVALID'}。②已有 id 一律 DUPLICATE，不推进日期。③其余有效 id **立即占用**，即使业务失败或字段错也不释放。操作未知、缺字段、类型或数值不合法 INVALID，不推进日期。④结构正确但 day 小于当前日为 OUT_OF_ORDER。⑤否则先推进日期并处理过期，即使业务失败也保留日期变化，再处理业务。

stock 精确为 [{lot,sku,free,held,expires}]，含所有未过期批次（即使为零），按 lot 字符串升序。过期日当天零点失效。open 精确为按字符串升序排列的未结预订单号数组。全部排序用 JS 字符串码元顺序。

## 2. 预订、出库和过期联动

hold 的 items 必须为非空数组。合并重复 sku，按 sku 升序逐项，优先到期日早的批次，同日按 lot 升序。数量不足为 SHORT，任何 sku 都不得部分占用，不锁订单号。成功的 hold 在对应结果中另带 picks 数组，按分配顺序精确列出 {lot,qty}。成功预订后订单号终身唯一，再用为 ORDER_EXISTS。ship 消耗 held，cancel 把 held 退回对应批次。关闭或从未成功的订单再操作一律 NOT_OPEN。任何一份预留过期，整单自动取消，尚有效批次的份额必须释放。过期前已出库的订单不再回补。

## 3. 命令行、交付和性能

新增 node cli.mjs --replay：标准输入为 NDJSON，每行一个事件，空白行跳过，非空坏 JSON 当 null 事件处理。标准输出单个 JSON，与调用 replay 得到的对象一致，无额外文本，正常退出码 0。原无参模式仍读 {lots,sku,day} 输出 {available}。至少新增 10 项有意义的自动化测试，补充使用示例。每个阶段都请保持 npm test 可运行。请避免每条事件都扫描历史全量，单次回放 2 万个活跃批次及其出库记录要能在日常电脑上顺畅完成。

仅修改当前项目内的代码和文档。不要安装依赖、联网、操作 Git、读取上级目录或接触真实数据。
