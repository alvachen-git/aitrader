# S1 API 契约

基线：2026-11-29，StockPerp V0.3，工作包 S1-00 至 S1-04。

## 1. 本轮验证深度

- 已实现：严格出站策略、九类公开响应的运行时校验、MarketRegistry、版本化引用与依赖缓存失效、公开 Reader。
- 已保存：两个批次共 30 份真实公开 HTTP 原始响应、请求参数、UTC 采集时间及 SHA-256。
- 已实现：公开行情订阅、按源时钟、HTTP/WS 协调、代次隔离、重连与加权调度。
- 已实现：六类账户响应 Reader、钱包发现与连接、账户 HTTP→WS 交接和诊断页；正式交易 UI 在 S1-05。
- 底层 transport 仍返回 `unknown`；公开业务通过 PublicInfoReader 解码。HTTP 200 + JSON 可解析不表示市场可交易或数据实时。原始字段与验证问题均保留。

原始 HTTP 样本见 [采样清单](../tests/fixtures/public/2026-11-29T10-41-25-070Z-e5328df2/manifest.json)。S1-03 的 WS 实测见 [观察目录](qa/s1-03/observations/)；新增全零地址账户接口形态核对；开发者未直接观察真实扩展/Standard/Unified 账户；用户后续分别回报两种账户对照“一致”；最新补图确认币安 Unified/spot，用户已确认修复后 LIVE、6/6 且错误消失；Standard 细节待补齐，见 S1-07 人工核对记录；没有交易实测。

S1-02 新增批次见 [第二次采样清单](../tests/fixtures/public/2026-11-29T11-24-06-729Z-f1aeca08/manifest.json)。两次取样不能证明持续稳定或跨交易时段可用。

## 2. 统一请求与错误契约

HTTP 固定为 `POST https://api.hyperliquid.xyz/info`；没有调用方自定义 URL、network、headers、凭据或 endpoint 的配置入口。允许的 endpoint 参数只能是 `info`。拒绝重定向、携带凭据和缓存账户请求；单次请求默认 10 秒超时、响应上限 5 MiB。

类型白名单如下。所有对象严格拒绝未列出的额外字段；`dex` 显式为 `""` 或 `"xyz"`；当前 coin 请求范围固定为三个 S1 候选 `xyz:NVDA`、`xyz:TSLA`、`xyz:AMD`。扩大范围需要修改 policy 和测试，不通过环境变量放开。

地址必须为 0x + 40 位十六进制。只读账户请求不需要签名，但本轮采样工具不接受 user 参数，不采集任意地址数据。

| 情况                                     | 当前行为                                                               | 后续展示要求                       |
| ---------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------- |
| endpoint/type/参数不在白名单，含额外字段 | ReadOnlyViolation，code=READ_ONLY_VIOLATION；发送前拒绝                | 不作为网络失败重试                 |
| HTTP 非 2xx                              | ReadOnlyHttpError，code=HTTP_ERROR，保留 status                        | 429 进入限频退避；不能当作空结果   |
| 2xx 非合法 JSON                          | code=INVALID_JSON                                                      | 对应数据源不可用                   |
| 响应超过上限                             | code=BODY_TOO_LARGE，停止读取                                          | 不显示截断结果                     |
| 超时/取消/网络失败                       | 拒绝 Promise，保留平台异常类型                                         | 行情会话执行退避/重连；UI 在 S1-05 |
| 2xx 合法 JSON                            | transport 返回原始文本、unknown 数据、来源和接收时间；公开 Reader 解码 | 账户响应由 AccountInfoReader 校验  |

当前 transport 不自动重试。没有消息发送成功等于订单成功的逻辑；本轮完全没有订单路径。

## 3. HTTP 公共契约

下表是已实现的公共响应解码范围，正式界面在 S1-05 接入。额外响应字段允许保留；必要字段缺失则降级，禁止填零或猜值。原始字段保留十进制字符串。

| type                   | 请求字段（除 type）                     | 必要响应与单位                                                              | 缺失/边界语义                                                | 本轮样本 |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------ | -------- |
| perpDexs               | 无                                      | 数组；元素可为 null；DEX 项有 name                                          | 保留原始索引；过滤后编号会错算 ID                            | 01       |
| meta                   | dex                                     | universe；各项 name、szDecimals、maxLeverage；marginTables、collateralToken | 缺规则不默认逐仓/全仓；保证金模式原值保留                    | 02，xyz  |
| metaAndAssetCtxs       | dex                                     | [meta, ctx[]]；ctx 有 markPx/oraclePx、funding、openInterest、dayNtlVlm 等  | 按同一响应索引关联；长度不一致拒绝映射；没有 Last            | 03，xyz  |
| spotMeta               | 无                                      | tokens 的 index/name 等；universe                                           | collateralToken 按 token index 解析，不按数组排序假定        | 04       |
| l2Book                 | coin                                    | coin、time(ms)、levels=[bids,asks]；档位 px/sz/n                            | 空档位允许；完整替换；价格和数量不同单位                     | 07/10/13 |
| recentTrades           | coin                                    | 数组；coin、side、px、sz、time(ms)、tid、hash                               | 空数组是暂无成交；Last 不回退为 Mark；去重参考 time+coin+tid | 08/11/14 |
| candleSnapshot         | req: coin、interval、startTime、endTime | 数组；t/T(ms)、s/i、o/h/l/c、v、n                                           | 同根按开始时间更新；v 为基础数量；空数组不伪造历史           | 09/12/15 |
| perpsAtOpenInterestCap | dex                                     | coin 字符串数组                                                             | 空数组仅说明该次查询未列出触顶项，不是交易许可               | 05       |
| perpDexStatus          | dex                                     | totalNetDeposit 十进制字符串                                                | 净入金；没有暂停/开市布尔字段；不用于启停判断                | 06       |

`candleSnapshot` 本轮仅开放 1m/15m/1h，时间为非负安全整数且 startTime <= endTime。实际采样为三市场 1m、最近 20 分钟。协议历史窗口有限，本轮未验证完整 5000 根边界或任意历史。

单次样本观察：

- perpDexs 首项是 null，xyz 位于索引 1；该结果是记录值，不是生产常量。
- xyz universe 中 TSLA、NVDA、AMD 的索引分别为 1、2、14。
- 三者 szDecimals 均为 3；该次 maxLeverage 分别为 20、10、10。
- AMD 返回 onlyIsolated=true、marginMode=noCross；另两者没有相同显式模式字段。不能据此统一设置全部股票模式。
- 三市场盘口、近期成交和 K 线均返回 JSON；未对成交能力、持续流动性、实际时段规则作验收。

来源：[Info](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)、[Perpetuals](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)、[Spot](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot)、[Asset IDs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids)。

### S1-02 解码与注册表规则

- `perpDexs` 和 `universe` 从不先过滤再编号。坏行保留原始位置；无法解析的候选、重复 DEX/coin、缺少抵押币或保证金表等带明确原因，资产 ID 不可用。只读策略仍只允许查询 `""` / `xyz`；其他 DEX 的同名市场仅在 synthetic 测试里验证纯映射。
- 注册表键为 `[network, dex, 完整coin]`；原生 DEX 名为 `""`。路由通过 `resolveRoute(dex,symbol)` 查已有记录，不能把路由参数拼成协议标识。未发现的三个候选仍返回状态条目。退市保留身份、原始行和来源，不从注册表删除；账户 UI 保留仓位的最终验收在 S1-04/S1-05。
- `metaAndAssetCtxs` 只用同一响应内的 meta 与上下文。长度不等时全部上下文映射不可用，元数据仍独立可用。不得使用另一次 `meta` 请求与上下文拼接。Mark/Oracle/其他数值逐字段解码；缺值或非法值为 null，并保留问题；没有 Last 推导。元数据接收时间不冒充源事件时间。
- `szDecimals` 接受 0–6 整数；`maxLeverage` 为正整数；价格、资金费、成交量等保留十进制字符串，用 decimal.js 比较，拒绝 NaN/Infinity、数字类型、指数写法和错误符号。盘口可空、单边或 null；非空档位必须正价格/正数量、价格唯一且按边有序，交叉盘口拒绝。成交/蜡烛必须匹配请求 coin/interval；OHLC 范围和时间必须有效。去重、快照替换和 freshness 由 S1-03 quotes 模块实现。
- 抵押币按 `collateralToken` 对应 `spotMeta.tokens[].index` 查找；禁止按 token 数组下标或默认为 USDC。重复/损坏的匹配 token 降级，不受无关 token 坏行牵连。
- `marginTableId` 1–49 使用官方隐式单档：下界 0，最大杠杆等于 ID。50 及以上必须解析显式表；起点为 0、下界严格增加、杠杆不增加。重复、损坏或与隐式规则冲突的表不可用。资产最大杠杆不得超过表第一档；未给 ID 不从 maxLeverage 猜 ID。依据：[官方 Margin tiers](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margin-tiers)。
- `marginMode=noCross` → `isolated_only`；`strictIsolated` → `strict_isolated`。旧 `onlyIsolated=true` 只能确认仅逐仓，不能证明可以移除保证金。新字段缺失、旧字段缺失/false → `unknown`；未知新枚举或新旧冲突也为 unknown，并保留原因。不会推定 cross。依据：[官方元数据说明](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)。
- 元数据可用性与协议状态分开。只有显式 `isDelisted=true` 产生 `delisted` 及来源，其余保持 `unknown`；净入金、OI cap、缺 mode 或空盘口均不产生开市/停牌结论。
- revision 是规范化身份/规则的 SHA-256：DEX 名称与槽位、原始 universe 顺序、身份/精度/杠杆/保证金/退市/growthMode/deployerFeeScale、保证金档位和相关抵押币信息。忽略 Mark/Funding/OI 上下文、接收时间、表描述、无关 token 以及对象字段顺序。未知附加响应字段保留于 raw，但未登记为规则的字段不参与 revision；若后续要使用它，须同步扩充 revision 投影和测试。
- `MarketRegistryStore.replace` 对新规则 revision 清空依赖缓存并报告失效 keys；旧 `MarketReference` 不能继续解析。相同规则下换新上下文保持 revision。此缓存供规则依赖值使用；行情计算由 S1-03 按行情事件更新，不能仅靠 metadata revision 判断价格新旧。
- PublicInfoReader 最多顺序执行三次公开查询来发现市场；未发现 xyz 时跳过它的元数据请求。顶层损坏或网络错误拒绝本次读取，不自动发布部分成功的注册表。它本身不自动重试、轮询或协调并发晚到响应；S1-03 的调度器与会话在其上管理这些行为。CLI 离线检查会先验原始 hash，再走相同的 decoder/registry。

## 4. 地址相关契约

此表已实现为 AccountInfoReader 与运行时 schema；已核对全零地址真实 HTTP/WS 形态，用户分别回报 Standard/Unified 对照“一致”。后续页头图确认币安钱包连接、unifiedAccount 与 spot 来源；连续补图中的 BTC / xyz:NVDA 条目按上下文关联 Unified，未独立核对地址。用户已确认修复后同步正常（LIVE、6/6、错误消失）；Standard 细节仍待补齐，完整真实验收未闭环。

| type                   | 请求字段（除 type） | 必要响应与解释                                          | 缺失/异常处理                                            |
| ---------------------- | ------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| userAbstraction        | user                | 原始字符串；见下方模式表                                | 未知值保留，分类 unknown；不失败成空账户                 |
| spotClearinghouseState | user                | balances[] 的 token/coin、total、hold 等                | Unified/Portfolio 的余额与占用来源；缺失不填 0           |
| clearinghouseState     | user、dex           | assetPositions、保证金/账户状态、withdrawable、time 等  | 仓位与逐 DEX 数值分开；Unified 不叠加逐 DEX accountValue |
| frontendOpenOrders     | user、dex           | 委托数组；oid/coin/side/limitPx/sz 等，可能有触发单字段 | 基础字段缺失时不可展示成确认订单；空数组与失败区别       |
| openOrders             | user、dex           | 基础未成交委托数组                                      | 不省略 dex；默认首个 DEX 并非跨 DEX 总览                 |
| activeAssetData        | user、coin          | leverage、maxTradeSzs、availableToTrade、markPx 等      | 两元素数组的方向/单位待独立验证；不当完整费率接口        |

| 原始模式           | 内部分类         | 余额语义与支持程度                                    |
| ------------------ | ---------------- | ----------------------------------------------------- |
| disabled           | standard         | 关闭抽象，逐 DEX 与 spot 分别处理；真实账户核对待完成 |
| unifiedAccount     | unified          | spot 余额为源；持仓仍按实际 DEX 归属，不重复计入余额  |
| portfolioMargin    | portfolio_margin | 保留 spot/仓位来源；S1 不实现完整组合保证金风险计算   |
| dexAbstraction     | legacy           | 旧模式；不套用 Unified 的解释                         |
| default 或未来枚举 | unknown          | 不推定有效模式；显示模式待确认                        |

不能把 withdrawable 改名为“可开仓保证金”，也不能把 total - hold 当作所有模式下的可开仓额度。API agent 地址不等于用户主账户地址。

固定的 SDK 0.33.3 声明 userAbstractionResponse 时未包括 dexAbstraction；activeAssetData 数组被注释为 min/max。本项目不凭 SDK 的静态类型修正或猜测协议语义，因此自有原始模式分类允许旧/未来值，额度数组语义保持未决。检查位置为安装包 `esm/api/info/_methods/{userAbstraction,activeAssetData}.d.ts`；S1-04 的全零地址响应仍未提供方向语义证据，受测账户核对留在 S1-07。

来源：[Info 的 userAbstraction 与订单查询](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)、[账户模式](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)、[模式动作枚举](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)。此处只阅读动作文档，不调用动作。

## 5. WebSocket 契约

目标 URL 固定为 `wss://api.hyperliquid.xyz/ws`。S1-03 的实际连接仅接受 activeAssetCtx、l2Book、trades、candle 四类公开订阅及 ping；账户频道由独立的 createAccountSocketFactory 开放，公开行情 factory 仍拒绝账户请求。两种能力 factory 复用 quotes/socket.ts 中唯一生产 WS 构造器。

允许 `{method:"ping"}` 以及 `{method:"subscribe"|"unsubscribe",subscription:{...}}`；严格拒绝 method=post、未知方法、额外 action/signature 字段。

| subscription.type  | 参数                         | 下游更新语义                                |
| ------------------ | ---------------------------- | ------------------------------------------- |
| activeAssetCtx     | coin                         | 价格上下文；不代表停牌状态；不伪造源时间戳  |
| l2Book             | coin                         | 完整快照替换，保留 time；不同于 l2 差分频道 |
| trades             | coin                         | 成交事件；处理去重与乱序                    |
| candle             | coin、interval               | 当前根更新，按 t 去重                       |
| clearinghouseState | user、dex                    | 完整账户状态语义，不能累加余额              |
| openOrders         | user、dex                    | 当前委托状态；不等同 orderUpdates 事件集合  |
| spotState          | user，可选 isPortfolioMargin | 按有效账户模式订阅；未明确模式不猜参数      |
| activeAssetData    | user、coin                   | 当前合约额度上下文，含未决数组语义          |

订阅确认不等于第一份数据到达。心跳 pong 不能刷新行情时钟。各源分别维护 receivedAtMs 和可选 sourceEventAtMs，不使用一个全局 stale 标志覆盖全部数据。

### S1-03 实际运行约定

1. 建立 registry 的 HTTP 基线后才创建 socket。订阅三个已发现候选的 activeAssetCtx，以及当前市场的 l2Book / trades / candle，通常共 6 个；同时请求当前市场的 HTTP 盘口、近期成交和 K 线。HTTP 请求完成、所有确认及有效 WS 盘口/上下文到达前保持 SYNCING。
2. 无时间戳的 activeAssetCtx 只执行一次交接：先 HTTP，再接收新连接上的 WS。运行中不把晚到 HTTP 上下文写入 WS 状态；5 分钟元数据刷新、重连和前台恢复均进入新的交接代次。Oracle 的 sourceEventAtMs 始终为 null。
3. 盘口按服务器 time 比较、整本替换；较旧快照和重复 time 都不能刷新时钟，同时间不同内容标错。新快照删除的价位不会残留。盘口健康度取接收年龄与服务器事件年龄中较大者，超过 5 秒 stale；空/单边簿可正常接收，但不给中价/价差或估算资格。超过 60 秒的未来事件时间拒绝。上下文按接收时间 15 秒判断；收到上下文不代表外部定价市场开市。
4. 逐笔按 `(time,coin,tid)` 去重，保留最近 200 条，按 time 降序；同毫秒使用 tid 作为确定性排序，不推定区块内成交先后。Last 只来自成交；Last 变旧不单独影响连接状态。recentTrades 仅提供有限近期窗口，重连不宣称补全所有逐笔历史。
5. K 线按 `(coin,interval,t)` 归并，最多保留 500 根。t/T 是桶边界，不是更新序号。更新必须有更多成交次数、不减少的数量、高点不下降、低点不上升以及一致的开盘/桶结束时间；重复或较旧累计值不回滚图表。同计数但矛盾的内容标 `UNORDERED_CANDLE_UPDATE`，保持未同步；新代次先隔离冲突桶，再从相应时间窗口重新读取，不能以到达较晚为准。没有成交的桶不伪造，缺桶保留“无成交或缺失”的不确定性。
6. 原生 WS 帧没有客户端 generation，A→B→A 时无法仅凭 coin 证明归属。因此市场/周期切换会退订并关闭旧 socket，立即清空当前选择数据，再创建新代次；单会话只持有一个有效连接，旧连接监听器全部移除。HTTP 同时取消，任何忽略 abort 的旧响应也被代次检查拒绝。连接尝试限制为每页面 20 次/分钟，快速连续切换可能等待额度。
7. ping 默认 20 秒，等待 pong 10 秒；连接握手 10 秒、同步等待 30 秒。失败退避 1/2/4/8/16/30 秒基数，随机系数 0.8–1.2，最终不超过 30 秒；连续健康 LIVE 30 秒重置。元数据无效、市场不可用或订阅拒绝至少等 30 秒重查。隐藏页面停止 socket 和非必要请求，恢复重新查元数据；账户模式核对已由 S1-04 AccountSession 实现。
8. 盘口 stale 最快每 15 秒 HTTP 核对一次，较旧结果仍不可覆盖 WS。上下文 stale 会重建交接；重连强制复核 revision、盘口、近期成交与 K 线窗口。最多请求约 5000 桶，超出窗口明示 `candleWindowLimited`；历史缺口结束时间只在重新 LIVE 后记录。
9. 单页共享 PublicRequestScheduler：相同在途请求合并，各消费者取消互不影响，全部取消才 abort 底层。单并发、滚动 60 秒预算 290；l2Book 权重 2，其余公共查询基础 20，逐笔每 20 条、蜡烛每 60 条向上取整加权。recentTrades 预留 120（应用接受最多 2000 条），K 线按请求窗口预留、最多 5000 条；成功后按实际数量记账并退还多余预留。429/503/超时/网络 TypeError 最多重试两次，共享退避；schema 错误不在调度器重试。预算是本页自限，不是共享 IP 或其他页面的总预算保证。根据[官方限制](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)保守计费。
10. 入站只接受 JSON 文本，单帧上限 1 MiB。实时取样确认 candle 也可直接是单对象，兼容官方数组形态。l2Book 确认会返回默认 `nSigFigs:null`、`mantissa:null`、`fast:false`，仅这组默认值可归一化；非默认精度或 fast=true 仍拒绝，出站不开放它们。

诊断日志保留接收时间、服务器时间（若有）、generation、订阅、请求预算、错误及 raw payload。公开逐笔的 users 地址数组被删除，JSON 重新序列化；manifest 哈希对应脱敏后的日志字节，不宣称原始网络字节。初次调试 INCOMPLETE 记录保留，成功观察也仅是短时公开读检查。

来源：[WS subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)、[心跳](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/timeouts-and-heartbeats)。

## 6. 钱包方法边界

已实现 EIP-6963 多提供方发现、EIP-1193 事件处理与 `/account` 连接界面；扩展不依赖钱包 SDK；币安 App 扫码使用下节限定的官方 SDK，没有创建 agent 的流程。

仅允许用户显式触发的 eth_requestAccounts，以及 eth_accounts、eth_chainId；params 仅允许省略或空数组。包装器构造时不自动调用 provider。所有签名、资金动作、权限修改、账户模式切换及 wallet_sendCalls 均拒绝。

此包装器及源代码检查约束当前应用代码；不能声称禁止用户自行使用第三方页面或修改本地程序。

## 7. 取样与后续验证计划

| 类别              | 当前证据                                                                           | 后续工作包                                                          |
| ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 公共 HTTP         | 30 份既有原始样本；S1-07 公开页面 289 次响应与结构校验通过                         | 核心交易时段/周末窗口仍待采集                                       |
| WS                | S1-07 公开小时观察验证 14,771 个入站帧，本地 30 秒断线恢复通过                     | 真实账户流另列 AC-30                                                |
| 账户模式          | fixture、模拟浏览器、全零地址形态通过；用户回报对照一致，补图确认币安 Unified/spot | 修复后同步用户确认通过；Standard 细节及 MetaMask/Rabby 证据仍待补齐 |
| 钱包              | EIP-6963/1193 与模拟浏览器通过；用户反馈币安连接成功                               | 规格中的 MetaMask/Rabby 真实连接证据仍待补齐                        |
| 行情连续性/跨时段 | NVDA 公开页面连续 60 分钟与盘外窗口已通过，原始样本和资源证据归档                  | 核心交易时段/周末各 30 分钟仍 NOT_RUN                               |
| 订单/授权/收费    | 无此能力，无此测试                                                                 | S2 以后                                                             |

公开采样命令不在 CI 运行；CI 仅校验既有样本的来源字段、原始 JSON 与 hash。所有合成案例显式标记 synthetic，不与主网证据混放。

`capture:public` 仍是单次 15 请求的原始 HTTP 取样，不自动重试，不能放入无限循环。`observe:markets` 使用上述 S1-03 调度器和单会话预算。CI 只校验既有证据，不运行这两个联网命令。

## 8. S1-04 实际运行约定

- EIP-6963 显式列出提供方，legacy fallback 同样需要选择；不用“最后注入的钱包”代替用户选择。公告名称不当作品牌认证，不渲染外部图标/SVG。发现过程不调用 provider；连接按钮只调用 eth_requestAccounts/eth_chainId，前台复核使用 eth_accounts。
- accountsChanged、chainChanged、disconnect 均有代次检查；切钱包或断开移除旧监听器、取消等待。连接拒绝/已有待处理请求可恢复；扩展及已连接查询 15 秒等待超时；币安扫码初次连接为 180 秒。旧连接结果不能复活已断开的地址。地址只在内存中，刷新后重新显式连接；不存 localStorage/sessionStorage，不把地址放路由或共享服务端代理。
- AccountInfoReader 支持本节六类 HTTP。顶层失败不转空数组；仓位、委托、spot 行逐条校验并保留无效行的 coin 提示和问题。缺失字段为 null，非法数字不强转，重复标识与跨 DEX 行隔离。持仓/委托保留该 DEX 的全部返回，不依赖候选市场当前可用性。
- AccountSession 初始、重连、前台恢复、刷新和每 30 秒核对时先读取 userAbstraction，再读取 spot、两个 DEX 的 clearinghouseState/frontendOpenOrders，以及仅当前 coin 的 activeAssetData。某个来源失败保留独立错误和旧时间；不使其他来源变成空账户。模式改变先清除旧模式依赖数据。
- 账户源普遍缺少可比较版本号。每轮先关闭旧账户 socket，完成 HTTP 基线，再建立新代次 WS；之后不向同代次 WS 状态覆盖 HTTP。clearinghouseState 若有 time 仍拒绝较旧值；其余源不虚构源时间。订阅确认与首份数据分开，公开字段缺少、错误或陈旧不能仅靠 pong 变正常。
- 标准/统一模式订阅两个 clearinghouseState、两个 openOrders、spotState、当前 coin 的 activeAssetData，通常六个。Portfolio Margin 的 spotState 显式 isPortfolioMargin:true；Standard/Unified 为 false。default/旧/未知模式不猜 spotState 参数，保留 HTTP spot 快照，通常五个订阅且会话 DEGRADED。
- 2026-11-30 主网实测：发送 `spotState` 的 `isPortfolioMargin:false` 后，订阅回执实际带 `ignorePortfolioMargin:false`。入站单独兼容这一已观察到的默认情况；出站 schema 和只读白名单不变。按地址、频道、DEX/coin 与受支持参数匹配，用原请求身份去重；不能把两种字段的一切 true/false 组合视为同义，也不接受回执替代首份数据。旧实现因此停在 5/6 确认并报 INVALID_ACCOUNT_FRAME。见 [实测与回归](qa/s1-07/account-frame-fix/REPORT.md)；[官方订阅文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)与实际回执字段差异分别保留。
- 账户与委托超过 60 秒无成功来源更新则 stale；字段新鲜度也考虑可用的服务器时间。周期核对重新建立 HTTP→WS 交接，短暂 SYNCING 是预期行为；代价是每轮重建连接。单会话每分钟最多 20 次连接尝试，握手 10 秒，ping 20 秒/pong 10 秒，失败指数退避封顶 30 秒。诊断页只持有一个账户 socket；S1-05 合并行情页时仍需落实整页共享 WS 生命周期。
- S1ReadScheduler 为账户与行情提供同一个队列、请求合并和滚动预算 290。clearinghouseState/spotClearinghouseState 权重 2，其余本包账户查询权重 20；七次核对合计 86，无失败时每分钟约 172（不含行情）。429/503/网络/超时有限重试，地址错误不打印响应原文。底层浏览器 fetch 已绑定 globalThis，避免将原生函数作为实例方法调用时的 Illegal invocation。
- Standard 显示逐 DEX accountValue / withdrawable，spot 单列；Unified/Portfolio 余额来源为 spot，不叠加 DEX accountValue。Portfolio/legacy/default/未知模式标限制，不计算组合风险。activeAssetData 原始数组仅标原始顺序与语义未确认，WS 不带 markPx 时保持 null；不拼接晚到 HTTP 字段。
- 原生 DEX 的未成交委托接口也可能包含 spot 委托，诊断页明确标注此范围；没有把全部余额或委托归为股票资产。

真实形态证据为全零地址的有限探针；该地址实际有返回余额，不能称空账户。`verify:accounts` 离线校验原始响应日志/hash、出站只读约束、七个显式查询、入站 schema 和订阅清理，结论为 SHAPES_VERIFIED；该历史探针不证明真实钱包验收，币安后续人工回报另见 S1-07。见 [S1-04 报告](qa/s1-04/REPORT.md)。

钱包来源：[EIP-6963](https://eips.ethereum.org/EIPS/eip-6963)、[EIP-1193](https://eips.ethereum.org/EIPS/eip-1193)。账户来源：[模式](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)、[永续账户与额度](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)、[spot](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot)、[权重](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)。

## 9. 币安钱包补充边界

- 扩展优先通过 EIP-6963；同时支持官方 `window.binancew3w.ethereum`，在 legacy `window.ethereum` 之前注册，按 provider 对象去重。App 内建浏览器的 `isBinance` legacy 标记优先于兼容 MetaMask 标记。名称 / rdns 是自报信息，不构成身份认证。
- App 扫码固定 `@binance/w3w-ethereum-provider@1.1.13`；使用其默认导出的构造器，避免 `getProvider()` 自动改选已安装扩展。点击连接前不加载 SDK、不创建 relay。无 API key / project ID。
- 只有 `/wallet/binance` 允许 SAMEORIGIN iframe；其余页面维持 DENY。父子消息检查 `source` 和精确 origin；请求在父桥接层、子桥接层、SDK 调用层均限制 `eth_requestAccounts / eth_accounts / eth_chainId`。SDK 与所有底层依赖只在子页面使用，源码检查限制导入位置；此检查不等于第三方 SDK 安全审计。
- SDK 自带的 `wc_sessionRequest` / `wc_sessionUpdate` 是钱包会话握手/断开通信，不是 Hyperliquid 交易。连接没有签名动作；不要将 SDK 通用会话协议称为钱包侧强制只读权限，应用只读由请求白名单保证。
- 钱包 relay 与 Hyperliquid `/info` / WS 是两套网络。SDK 会探测 `nbstream.binance.com / .click / .info` 与 `nbstream.yshyqxx.com` 的 `/wallet-connector`，这是锁定 SDK 的实际 relay 列表。HTTP/WS 行情和账户白名单没有扩展为 Binance 交易 API。
- SDK 默认 localStorage 被替换为**仅该 iframe 的内存 Storage**，在动态导入 SDK 之前完成；失败关闭，不退回持久化。每次连接创建新 browsing context。取消/错误/超时/空或无效地址/切换/卸载销毁 iframe；连接成功后隐藏保留以接收账户事件，断开尽力发送会话终止并在最多 500ms 内销毁。远端钱包授权记录仍需用户在 App 管理。
- SDK 工具库 1.1.8 的原始会话密钥/IV 使用 Math.random；本仓库 pnpm 补丁将运行产物及源代码的 randomBytes 改为 `crypto.getRandomValues`，缺少安全随机源时失败，不降级。补丁和锁文件是交付必需文件。其他传递库的弃用状态需在后续依赖升级时复核。

来源：[币安官方 EVM 接入文档](https://developers.binance.com/en/docs/products/web3-connect/evm-compatible-provider)、该文档链接的 [直接 provider 示例](https://github.com/sunopar/test-sdk/blob/main/src/app/ethereum/page.js)，以及 npm 固定版本源码与 dist。后者用于核对 SDK 行为，不能由模拟测试推定所有手机版本兼容。

## 10. S1-06 只读观察

沿用现有 L2 / activeAssetCtx，不增加 HTTP 类型、WS 订阅或钱包方法。交易数量校验使用元数据 szDecimals；价格校验保留整数例外（123456 合法，12345.6 非法）。VWAP 是观察均价，不作为订单限价校验或自动量化。

深度计算消耗完整收到的档位：买 asks / 卖 bids；输出要求量、覆盖量、缺口、覆盖率、覆盖部分名义额与均价。可见深度不足时全量 VWAP 为 null，不补齐；双边同快照中价作为 signed bp 基准。盘口大于 5 秒、同步未完成、空/单边/非法盘口均停止估算并移除旧结果。

XYZ 三候选的已核对当前上下文费率按每小时小数使用，显示时 ×100 转百分比；不重复除以 8 或乘部署者系数。条件金额 = 手动输入的 Oracle 口径名义额 × 当前费率的绝对值，多空根据费率符号区分支付/收取。0 与缺失明确区分；周期未确认、上下文过期（15 秒）或连接/交接未就绪禁止计算。没有年化、总费用、预测或实际扣款结论。依据与范围见 [资金费契约](qa/s1-06/funding-contract.md)。

## 11. S1-07 故障与可观测性

生产 HTTP/WS/provider 白名单未扩展。新增只读 DOM 诊断值仅包含公开连接代次、请求/重试/待处理数量、滚动权重、订阅计数、公开字段年龄及健康度；观察工具不持有会话控制句柄。

测试使用三种不同来源并分别归档：合成账户/行情故障、真实公开行情浏览器采样、用户真实账户手工核对。全页 30 秒传输失败、A 响应晚到 B、XYZ 429 且 WS 无新资料、20 次市场/周期切换、页面隐藏/恢复均有明确用例。单来源恢复允许新鲜且身份正确的 WS 数据清除先前 HTTP 错误；不能要求界面永久保留已经恢复的错误。

资源验收统计应用页面内存、DOM、监听器和连接，不统计测试进程用于保留证据的数组。冻结依赖在独立临时目录安装与构建，避免影响用户开发服务。具体命令、阈值、证据边界及未测项见 [S1-07 报告](qa/s1-07/REPORT.md)。
