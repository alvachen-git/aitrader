# S2-03 订单标识、nonce 与待确认意图恢复

核对日期：2026-11-30。此包实现本地意图生命周期、持久化、测试网只读恢复适配器，以及使用合成数据的可操作演练页。它不是签名器或订单执行器，不能把 journal 中的 `prepared` 或 `open` 当成发送权限。

## 1. 标识与 nonce

每次创建使用 Web Crypto 生成 32 字节熵，分别编码为独立的 128-bit `clientIntentId` 和 128-bit hex `cloid`。记录保留完整 `network / account / signer / walletId / dex / full coin / assetId / metadata revision`，请求恢复时使用实际账户地址。首版只支持直接主账户，要求 signer 等于 account；agent、子账户和 vault 尚未开放。

官方按 signer 记录 nonce，保存最高的 100 个已用值；交易的 nonce 还需处于链上区块时间前两天至后一天的窗口。本站使用 `max(Date.now(), lastNonce + 1)` 并持久化高水位；不是 Ethereum 连续 nonce，也不声称掌握链上已用 nonce 集合。[官方 nonce 规则](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)

同毫秒及小幅时钟回拨继续单调增长；本地高水位比当前时钟领先超过 60 秒时拒绝继续分配，要求先解决时钟问题。60 秒是本站保守策略，不是交易所窗口。分配失败、不支持安全随机数、超出安全整数或碰到标识冲突时不返回新意图。放弃未发送意图也不会回退 nonce。

跨标签协调范围为同一 origin、同一浏览器 profile、同一测试网 signer。其他设备、其他 origin、其他 dApp 和被清除的站点存储无法由这里协调；后续真实签名联调必须考虑这些边界。nonce 被本地分配不代表已使用于链上，也不能用于推断订单是否已落地。

## 2. 持久化与边界

- 实际基础设施：IndexedDB `stockperp-testnet-execution-v1`；演练独立使用 `stockperp-testnet-simulation-v1`。公开行情页不会自动创建执行记录。
- 每个 signer 一条 journal 记录。Web Locks 按数据库/网络/signer 互斥，IndexedDB 单个严格持久性 readwrite 事务原子保存 nonce 高水位和新意图。只有事务 `complete` 后才返回成功；页面没有回退到内存或 localStorage 的路径。
- 写入失败、锁不可用、未知版本、损坏记录或身份不符时停止新增，不清空记录、不把高水位重置。事务失败没有半份意图或已返回但未保存的 nonce。每次 API 调用重新读取，跨标签中的旧页面状态不能绕过持久化门禁。
- 采用严格字段白名单，只存恢复需要的规范化草稿、标识、nonce、阶段、时间、版本及最小成交事实。没有私钥、完整签名、可重放签名请求、钱包消息或原始服务端错误入库。
- 当前每账户最多 500 个意图，每意图最多 10,000 条去重成交事实；满额时报错，不自动淘汰未知记录。没有账户数据上传、自动清理、历史归档/导出界面或数据库迁移。站点存储可能被用户/浏览器清除，这不等于取消交易所订单。

## 3. 意图生命周期

| 阶段                               | 含义及允许行为                                                              |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `prepared`                         | 意图与 nonce 已落盘；尚未跨越发送边界，可显式放弃                           |
| `abandoned`                        | 只代表本地未发送意图被放弃，保留记录和 nonce                                |
| `unknown`                          | 已记录可能发送、查询失败、冲突或无法识别结果；只能继续查询，不自动重发/重签 |
| `open`                             | 已通过相关只读证据找到订单                                                  |
| `partially_filled`                 | 仍挂单且已知成交量大于零                                                    |
| `filled` / `canceled` / `rejected` | 由支持的订单状态和成交证据判定；取消不抹除已成交量                          |

未来执行器必须先成功调用 `markDispatch` 将阶段落盘为 unknown，才可进行网络发送。崩溃发生在记录之后、实际发送之前，也会保守保持 unknown。刷新后 prepared 仍可明确辨认是“本地未发送”；只要跨过发送边界，就不能再用“放弃”清除未知结果。

当前新增意图门禁对账户内 prepared / unknown 保守阻止新增，不依赖方向、市场或元数据版本，因此切市场不能绕过。撤单与既有仓位管理的独立执行路径在 S2-05 实现，不把此新增订单门禁直接套在未来撤单上。

草稿精度、预览时效、账户风险放行仍由 S2-02 及后续执行前复核承担；journal 是最小持久化基础，不是再次验算所有协议规则的模块。迟到签名及执行前的新鲜度检查属于 S2-04/05。

## 4. 只读恢复顺序

`RecoverySession` 固定一个 scope，执行：

1. 为该意图保存新的 recovery token 和 revision。
2. `orderStatus`，以 `oid: cloid` 查询。
3. `frontendOpenOrders`，带该意图的准确 DEX。
4. `userFillsByTime`，`aggregateByTime:false`，起点为创建时间前 120 秒，终点固定为本次查询窗口。
5. 合并事实后，只有 token/revision 仍匹配才提交；新一轮恢复、断开或切账户可使旧结果失效。

测试网恢复 transport 与公开 transport 的请求白名单分开。只允许固定测试网 `/info`，禁止 URL 覆盖、重定向、凭据、Exchange 写请求和自动重试。响应的环境、请求身份和接收时间也核对。关闭 session 中止请求，并在迟到返回及实际提交事务时再次检查，不影响其他 scope 或删除未决意图。

`unknownOid`、空委托、空成交本身不证明此前未发送。查询失败、HTTP 429、无效响应、未知状态枚举、跨来源冲突、无进展的分页或历史上限都会保留 unknown。主页面当前没有个人账户查询入口；实际 transport 待 S2-04/05 连接真实测试账户后联调。[官方订单与成交查询](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)

## 5. 对账、分页与累计事实

- 用 cloid 或已确认 oid 关联，校验完整 coin、方向、原数量、限价及来源身份。不把同价同币的陌生成交归给本意图；没有 oid 关联时保持未知。
- 根据订单状态、未成交委托和成交量交叉核对。快照并非原子，发现矛盾保持未知；已知累计成交量不回退。取消响应的零剩余量不会被推算成全部成交。
- 成交键为 `coin + oid + tid`，重放只保留一份；同键内容冲突返回未知。金额用精确十进制加减，未用 Number 汇总数量。保存 fee 与 builderFee 的原字段，本包不求和，避免将已包含的 Builder 费再次加入。
- 分页沿最后时间戳继续，故意重叠边界并去重。以 500 行作为保守续页阈值，兼容文档通用时间分页说明；实际 fills 接口每页最多 2000、历史仅最近 10000。达到 10000 行、32 页或满页时间戳不能前进时，停止并标记未知，不猜测完整历史。
- REST 恢复与重复查询去重已实现；真实 WS 订阅、REST/WS 统一 reducer、取消与成交执行竞态在 S2-05 验证，不能由本包 REST 演练推出它们已经完成。

## 6. 验证入口

运行 `./pnpmw dev:testnet`，打开 [本地恢复演练页](http://127.0.0.1:3150/recovery-lab)。它使用真实 Web Crypto / IndexedDB / Web Locks、合成账户、模拟恢复响应，不执行真实账户查询或交易。正式执行库与演练库隔离；演练数据不会成为测试网订单。

实现：`packages/execution-domain/src/intent.ts`、`recovery.ts`，`packages/hyperliquid-testnet/src/journal.ts`、`recovery-reader.ts`、`http.ts`。自动化覆盖与实际浏览器检查见 [S2-03 交付报告](qa/s2/03/REPORT.md)。
