# 订单响应与批量执行架构

最初记录 2026-12-01，阶段 B 实现更新于 2026-12-02，并重新核对官方批量/限流接口。当前交付为本地测试网单笔和人工确认的批量交易；组合套利与浏览器外执行服务仍待开发。下方早期诊断与测量保留原有时间范围。

## 诊断

用户截图选中“目前委托”，撤销后本应移出；旧“历史与恢复”只有浏览器本地 journal，已撤委托缺少清晰入口，外部界面下的委托也没有账户历史列表。现已接入 `historicalOrders`，命名为“历史订单”，含已撤销筛选，恢复日志收进详情。

之前响应改进解决了按钮反馈，但没有解决所有等待：

- 每次预览/提交都重读四份品种 metadata；有些只是资产编号、精度、抵押品配置。
- `orderUpdates` 主要作为 REST 失效通知；自动核对存在 8 秒间隔，且核对日志后才整组发布账户快照。账户慢读会拖住订单展示。
- 下单/撤单的账户级写锁一直持有到 HTTP 回执；一次未知订单会阻止新开仓。这是现有风险边界，不能简单删除锁来支持套利。
- v1 IndexedDB 按 signer 存储整份 journal，每次交易需要解析和写回整份数据；每 signer 最多 500 个下单意图、500 个撤单记录。这不是无限历史库。

## 官方参考及可借鉴部分

| 来源                                                                                                                        | 官方机制                                                                            | 本项目采用/规划                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [Hyperliquid WebSocket POST](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/post-requests)    | 同一连接支持 info/action，通过唯一 id 对应响应                                      | 已加入预热的 action 通道；未就绪直接 HTTP；发出后失联不能通过另一通道重发 |
| [Hyperliquid 订阅](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)              | orderUpdates 和 userFills 分别提供订单与成交事件                                    | 已让订单事件先更新订单 UI；账户资金、成交费用和持久恢复继续独立核对       |
| [Hyperliquid Nonces/API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets) | 建议独立交易进程使用独立 API wallet、原子 nonce、约 0.1 秒批次；ALO 与 IOC/GTC 分组 | 下一阶段设计专用执行调度，不把人工点击简单循环并发                        |
| [Coinbase FIX best practices](https://docs.cdp.coinbase.com/exchange/fix-api/best-practices)                                | 推荐批量新增/撤单；该接口每批最多 15 条，并按一个消息计数                           | 借鉴批量调度，数量与限流需按 Hyperliquid 自身协议实现，不能照搬 15        |
| [Coinbase ExecutionReport](https://docs.cdp.coinbase.com/exchange/fix-api/order-entry-messages/order-entry-messages5)       | 回报区分 accepted/partial/filled/canceled/rejected，带唯一订单及执行标识            | 接收指令、订单状态、成交和账户快照分开；请求接受不能显示成成交            |
| [Hyperliquid 优化指南](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/optimizing-latency)               | 更低延迟可涉及近端运行、节点数据、撮合/共识路径                                     | 后续评估执行节点部署位置；不能从浏览器 UI 优化推断撮合延迟                |

`fast cancel` 有文档差异：[Exchange API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint#cancel-order-s) 写明 `f: true` 不能用于 trigger orders，并写着“当前没有额外效果”；优化指南推荐 fast flag。没有依据承诺它已在当前测试网降低延迟，本轮不以它作为提速成果，也没有启用优先费或改变账户模式。

## 本轮已实施

1. 历史订单：账户级最近最多 2,000 条订单加本地记录，按市场和状态筛选，每页 50 行，失败保留旧数据；切账户清除旧数据，晚到请求不得回填。来源上限见 [Info API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#retrieve-a-users-historical-orders)。这仍不是无限期历史归档。
2. 订单显示快速通道：只接受已确认账户订阅的有效报告，按 coin/OID/cloid 对应与去重，忽略陈旧/终态回退。回报可先于 POST 响应绘制，不等待 8 秒后台核对或慢余额请求。它不预造持仓、余额或费用；持久 journal 仍使用既有核对机制。
3. 品种定义最多复用 10 秒：服务实例内存，期限从最早请求时间/收到时间较早者计算；过期必须重读，失败不取旧数据。断开、同步降级、市场规则冲突和下单拒绝清除。账户、资金、持仓、手续费、盘口、XYZ 限制和会话授权均不缓存。
4. 写通道预热：启用交易会话时以公开 metadata 检查 WebSocket POST 能力；就绪后用唯一 request id 发签名 action。初始握手不阻塞交易，未就绪的本次动作仍 HTTP。动作进入 send 后，断线、超时和不匹配响应保持未知；绝不自动 HTTP 补发。原 nonce、跨标签锁、签名过期和先记日志后发送均保留。

热路径 HTTP 信息读取数量（不含钱包本地 RPC、后台显示读、最终执行请求）：

| 操作           | 原来 | 品种缓存命中后 |
| -------------- | ---: | -------------: |
| BTC 提交前校验 |   12 |              8 |
| XYZ 提交前校验 |   15 |             11 |
| 单笔撤单校验   |    6 |              2 |

BTC 提交的 8 路读取可以在一轮并发内完成。缓存失效仍走完整查询；不承诺所有情形都是热路径。预览结果与最终确认之间仍重新检查实时风险条件。

## 后续交付阶段（2026-12-02 更新）

### A. 面向连续操作的订单管理器（队列、索引记录与请求预算已实现）

本轮已实现有界执行队列、账户级资金预留、撤单专用通道和逐项移除。两条常规执行通道，第三条只允许撤单；普通在途/排队项最多 20，撤单最多 8。短事务原子分配 nonce、意图和预留，网络等待不占账户写锁。已发送未知订单保留预留，额度内可继续操作；未发送队列只在当前页面内存存在，刷新不会续发。详细边界、自动回归和用户验收见 [execution-queue-v1](../qa/execution-queue-v1/REPORT.md)。

2026-12-02 已补齐按订单/撤单/事件索引的 v3 记录库、旧库无损迁移及分页归档，以及同浏览器跨标签页的请求权重和账户配额协调。原始 `signers` 保留为迁移备份，不删未知订单。状态事件保存变更摘要，不宣称可完整事件回放。记录库与限流自动验证见 [indexed-execution-v1](../qa/indexed-execution-v1/REPORT.md)。**真实签名的长时间吞吐与拥塞验收仍未完成**；通过 100/500 次有界准入和千条本地记录测试，不代表同时发送 500 笔交易。

- 将网络等待移出账户全局写锁。先在短事务里创建不可变意图、分配 nonce、预留账户风险预算，再异步发送；资金不足、未知在途曝光及连接状态参与准入。
- 明确区分 queued、sending、accepted、open、partial、filled、cancel-pending、canceled、rejected、unknown。数量与金额只来自可靠事实。
- 有界优先队列：撤单/风险减仓优先于新开仓，重复点击幂等；达到容量明确拒绝或暂停，不无限堆积。用户取消排队动作、草稿失效或授权到期后不得发送。
- 本地 journal 升级为按订单/事件索引的记录库，nonce 分配与意图写入仍原子。保留 v1 原始备份和未知订单，迁移可重放，不能删历史来绕过容量上限。
- 验收：100/500 条在途意图的压力样本、限流/断线/重复乱序回报、跨标签 nonce 唯一性、总预留不超可用、无重复委托；分别报告排队、发送、回执、画面 P50/P95/P99。

### B. 批量订单与撤单（本地实现，真实账户验收待完成）

- 批量动作一次签名与发送，每一行独立 cloid/结果；逐行处理部分成功、拒绝和未知。批次接收不等于全部成功。
- 已扩展每批权重、每个子订单地址计数及同源跨标签 WebSocket 连接/消息/订阅/在途 POST 预算。未知请求先按 cloid 核对，不盲目重发。
- 回报驱动事件账本，断线通过快照+增量对齐；显示/历史查询分页、低优先级，不能挤占撤单链路。
- 验收：10/50/100 条不同批次、部分成功/拒绝、限流、回报丢失、进程重启后恢复。性能测试使用模拟或明确授权的测试网账户，不凭空承诺每秒下单数。

实现范围：同一市场 2–100 笔 GTC 开仓或已选订单撤单；共用一轮发送前账户/市场检查。整批原子准入、分配一个 nonce，逐笔生成 cloid 并保留独立资金预留与结果。队列 20 个常规组、8 个撤单组，风险未结清的普通子项最多 256；不是无限并发。v4 索引支持同批 nonce，拒绝跨批复用；v3 旧记录迁移保留未知结果和高水位。

恢复调度优先未确认撤单、未知订单与已变化订单；同一批核对复用委托/成交查询，最多 8 路并发；普通挂单每轮最多核对 24 项，避免低优先级后台查询耗尽额度后反复卡住取消。发出后失联只恢复查询，刷新不会重发未完成批次。

协议依据：[Exchange endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)、[rate limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)。批量 REST 权重为 `1 + floor(n/40)`，地址请求按 n 个子项计数；本地 WebSocket 准入低于官方上限，但其他站点/设备共用出口 IP 的流量不在本地账本内。批量不保证全部接收或原子成交。

验证详情：[batch-execution](../qa/batch-execution/REPORT.md)。浏览器关闭/刷新后的本地记录恢复已用模拟交易所验证；真实浏览器崩溃、钱包、网络和长期签名吞吐不能据此判定通过。批量 reduce-only、跨市场及无人工确认自动策略未纳入本阶段。

### C. 组合套利执行（按用户决定延期）

2026-12-02：C1 后台执行与 C2 多腿自动化暂不实施，详见 [延后清单](DEFERRED_EXECUTION.md)。当前先交付[主网人工交易第一版](../qa/mainnet-v1/IMPLEMENTATION.md)。

- 独立于浏览器页面生命周期的执行服务；凭证保管与授权范围单独设计。现在 30 分钟浏览器内存会话不适合无人值守策略。
- 每组交易都有 strategy/group/leg ID，指定腿顺序、滑点、超时、最大净敞口及回补策略。
- 批量报文不保证多腿原子成交。一腿成功另一腿失败必须进入可见的敞口处理流程；补单/对冲的范围应由用户事先明确配置。
- 全局停止/撤单、限额、心跳与告警；模拟回放、纸面运行、测试网故障演练后，再讨论受控实盘验收。
- 验收：每条故障路径都能解释剩余敞口，禁止无限追价/重试；实测成交滑点与裸露时间。没有这些证据，不能对客户称为套利执行平台。

## 速度度量与结论边界

需要分别测量：点击到首反馈、排队、校验、签名、send 到回执、订单回报到显示、后台账户最终一致。只有第一项快不能称为交易快。

本轮从本机做 8 组交替只读 l2Book HTTP/WS 请求，结果保存在 `docs/qa/responsiveness-v2/public-transport-probe.json`。这是 Node 客户端、连接预热后的公开读请求，不是用户浏览器，也不是签名订单/撮合测量。两种传输都有抖动，不能据此保证 WS 写单必定更快。实际客户端编排对比使用相同固定延迟 fixture；真实钱包交易和更长压力测试另行验收。
